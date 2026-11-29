// ============================================================
// Ship writes, shared by the player sheet and the GM dashboard.
//
//   campaigns/{campaignId}/ships/{shipId}       one document per ship
//   campaigns/{campaignId}/settings/main        { activeShipId }
//
// The hold is a map of stacks (js/ship-calc.js holdKey()), and every
// change to it, and to the chest, is an atomic counter change
// (increment()) on just that stack's quantity. So two players stowing or
// taking at the same moment never overwrite each other, and — unlike a
// transaction — the change shows on screen at once, saves in the
// background, and is queued while offline like every other write.
// Moving an item between a character and the ship writes both documents
// in one batch, so it is never in both places, or in neither.
//
// What counters can't stop on their own:
// - If two people take the very last of a stack in the same second, both
//   get it. The stack goes below zero and stops showing; the next stow of
//   that item fills it back up to zero first, so nothing vanishes.
// - Two people taking Doubloons at once could overdraw the chest, so
//   firestore.rules refuses a chest below zero, and the second one is
//   put back with a message.
// ============================================================

import {
  collection, doc, setDoc, updateDoc, deleteDoc, addDoc, deleteField, increment, writeBatch, FieldPath,
  runTransaction
} from "https://www.gstatic.com/firebasejs/10.13.2/firebase-firestore.js";
import { db } from "./firebase-init.js";
import { trackWrite } from "./sync-status.js";
import {
  resolveShip, SHIP_VALUE_FIELDS, defaultShip, holdKey, holdFields, toHoldItem, qtyOf,
  addToInventory, takeFromInventory, bottlesAfter
} from "./ship-calc.js";

export const shipsCol = (campaign) => collection(db, "campaigns", campaign, "ships");
export const shipRef = (campaign, shipId) => doc(db, "campaigns", campaign, "ships", shipId);
export const settingsRef = (campaign) => doc(db, "campaigns", campaign, "settings", "main");
const charRef = (campaign, charId) => doc(db, "campaigns", campaign, "characters", charId);

// An error with a message meant for the player.
export class ShipError extends Error {}

// Turns any failure into a message worth showing.
export function shipErrorMessage(err) {
  if (err instanceof ShipError) return err.message;
  if (err?.code === "permission-denied") {
    return "The database refused this — publish the current firestore.rules (ships and settings) in the Firebase console.";
  }
  if (err?.code === "invalid-argument") {
    return `Couldn't save: the database rejected the data (${err.message}).`;
  }
  if (err?.code === "unavailable" || err?.code === "failed-precondition" || !navigator.onLine) {
    return "This needs a connection — try again once you're online.";
  }
  return `Couldn't save${err?.code ? ` (${err.code})` : ""} — check your connection.`;
}

const rawInventory = (char) => (char.inventory || []).map(i => i.type ? i : { ...i, type: "item" });

// ---- Ships ----

// `type`: a js/ship-catalog.js entry, or null for a custom ship. `extra`
// fields (e.g. imageUrl) go on top of the type's values.
export function addShip(campaign, name, type, extra = {}) {
  return trackWrite(addDoc(shipsCol(campaign), { ...defaultShip(name, type), ...extra }));
}

// Ships saved before story changes were stored separately carried a full
// copy of their type's values. This rewrites one to the current shape:
// overrides (custom ships only) and hullDamage, the old copied fields
// removed. Run by the GM Dashboard once it has the ship types loaded.
export const isLegacyShip = (raw) => !!raw && "hullMax" in raw && !("overrides" in raw);

export function migrateLegacyShip(campaign, shipId, raw, catalog) {
  const ship = resolveShip(raw, catalog);
  const update = { overrides: ship.overrides, hullDamage: ship.hullDamage };
  if (ship.holdNeedsMigration) update.hold = ship.holdMap;
  ["hullMax", "hullCurrent", "typeName", ...SHIP_VALUE_FIELDS.filter(f => f !== "hull")].forEach(f => {
    if (f in raw) update[f] = deleteField();
  });
  return trackWrite(updateDoc(shipRef(campaign, shipId), update));
}

export function updateShip(campaign, shipId, fields) {
  return trackWrite(updateDoc(shipRef(campaign, shipId), fields));
}

export function deleteShip(campaign, shipId) {
  return trackWrite(deleteDoc(shipRef(campaign, shipId)));
}

export function setActiveShip(campaign, shipId) {
  return trackWrite(setDoc(settingsRef(campaign), { activeShipId: shipId || null }, { merge: true }));
}

// ---- Hold and chest ----
//
// Every function takes the ship as this page last saw it (a resolveShip()
// result) to know which stacks exist, issues its write at once, and
// returns { count, saved }: `count` is what was moved or changed (for the
// message), `saved` the write's promise (for errors).

const holdPath = (key, field) => new FieldPath("hold", key, field);

// A ship whose hold is still the older list gets it rewritten as the map
// first (queued writes to one document apply in order).
function ensureHoldMap(campaign, shipId, ship) {
  if (!ship.holdNeedsMigration) return;
  ship.holdNeedsMigration = false;
  trackWrite(updateDoc(shipRef(campaign, shipId), { hold: ship.holdMap }));
}

const liveStack = (ship, key) => {
  const entry = ship.holdMap?.[key];
  return entry && Number(entry.qty) > 0 ? entry : null;
};

// The fields that make a stack what it is (holdKey() is built from them).
const IDENTITY_FIELDS = ["type", "name", "magnitude", "armorValue", "woundDice"];

// Field/value pairs that add `qty` of `item` to its stack.
// - A new stack, or one emptied earlier, gets all of the item's fields.
//   An emptied stack can sit below zero (two people took the last one at
//   once), so it is filled back up to zero as well, or the stow would
//   vanish into the gap.
// - An existing stack keeps its own category and note (unless
//   `replaceFields`, for an edit that merges into it), but its identity
//   fields are written again, from the stack itself: if someone throws it
//   out in the same moment, it comes back whole instead of as a bare count.
function addPairs(ship, item, qty, { replaceFields = false } = {}) {
  const key = holdKey(item);
  const live = liveStack(ship, key);
  const stored = ship.holdMap?.[key];
  const below = !live && stored ? Math.min(0, Math.floor(Number(stored.qty)) || 0) : 0;
  const pairs = [holdPath(key, "qty"), increment(qty - below)];
  const fields = !live || replaceFields
    ? holdFields(item)
    : Object.fromEntries(Object.entries(holdFields(live)).filter(([f]) => IDENTITY_FIELDS.includes(f)));
  if (live && item.addedBy) fields.addedBy = String(item.addedBy);
  Object.entries(fields).forEach(([f, v]) => pairs.push(holdPath(key, f), v));
  return pairs;
}

// Taking the last of a stack leaves it in the map at 0. Deleting it right
// away could wipe out a stow landing in the same moment, so once that
// write has saved, this tidies empty stacks away in a transaction, which
// only deletes what is still at exactly 0 on the server (below zero is
// left for the next stow to fill, see addPairs()). Housekeeping only:
// offline or busy, it just doesn't happen this time.
function pruneEmptyStacks(campaign, shipId) {
  const ref = shipRef(campaign, shipId);
  runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const hold = snap.exists() ? snap.data().hold : null;
    if (!hold || typeof hold !== "object" || Array.isArray(hold)) return;
    const empty = Object.keys(hold).filter(k => Number(hold[k]?.qty) === 0);
    if (!empty.length) return;
    const [field, value, ...rest] = empty.flatMap(k => [new FieldPath("hold", k), deleteField()]);
    tx.update(ref, field, value, ...rest);
  }).catch(() => {});
}

const write = (promise, count = 1) => ({ count, saved: trackWrite(promise) });

// A write that may empty a stack: tidies up after it has saved.
function writeThenPrune(promise, count, campaign, shipId, emptied) {
  const result = write(promise, count);
  if (emptied) result.saved.then(() => pruneEmptyStacks(campaign, shipId), () => {});
  return result;
}

export function addToHold(campaign, shipId, ship, item, qty) {
  ensureHoldMap(campaign, shipId, ship);
  const n = Math.max(1, Math.floor(qty) || 1);
  const [field, value, ...rest] = addPairs(ship, item, n);
  return write(updateDoc(shipRef(campaign, shipId), field, value, ...rest), n);
}

// One more / one less (never below 1 — "Throw out" removes a stack).
export function changeHoldQty(campaign, shipId, ship, key, delta) {
  ensureHoldMap(campaign, shipId, ship);
  return write(updateDoc(shipRef(campaign, shipId), holdPath(key, "qty"), increment(delta)));
}

export function removeFromHold(campaign, shipId, ship, key) {
  ensureHoldMap(campaign, shipId, ship);
  return write(updateDoc(shipRef(campaign, shipId), new FieldPath("hold", key), deleteField()));
}

// Edit a stack: name, category, qty, note, magnitude / armor / dice. If
// that moves it onto another stack (a new name), the two are merged and
// the merged stack takes the edited category (and note, if one is given).
export function editHoldItem(campaign, shipId, ship, key, changed) {
  ensureHoldMap(campaign, shipId, ship);
  const old = ship.hold.find(i => i.id === key);
  if (!old) throw new ShipError("Someone already took that.");
  const next = { ...old, ...changed };
  const newKey = holdKey(next);
  const ref = shipRef(campaign, shipId);
  if (newKey === key) {
    const pairs = Object.entries(holdFields(next)).flatMap(([f, v]) => [holdPath(key, f), v]);
    if (!next.note) pairs.push(holdPath(key, "note"), deleteField());
    pairs.push(holdPath(key, "qty"), increment(qtyOf(next) - qtyOf(old)));
    const [field, value, ...rest] = pairs;
    return write(updateDoc(ref, field, value, ...rest));
  }
  const [field, value, ...rest] = [
    new FieldPath("hold", key), deleteField(), ...addPairs(ship, next, qtyOf(next), { replaceFields: true })
  ];
  return write(updateDoc(ref, field, value, ...rest));
}

// Adds (delta > 0) or takes (delta < 0) Doubloons. The check here uses
// this page's copy; firestore.rules refuses a chest below zero, which
// catches two people taking at the same moment.
export function changeChest(campaign, shipId, ship, delta) {
  const d = Math.floor(delta);
  if (ship.chest + d < 0) throw new ShipError(`There are only ${ship.chest.toLocaleString("en")} Dbl. in the chest.`);
  const { count, saved } = write(updateDoc(shipRef(campaign, shipId), { chest: increment(d) }), Math.abs(d));
  return {
    count,
    saved: saved.catch(err => {
      if (d < 0 && err?.code === "permission-denied") {
        throw new ShipError("Someone took Doubloons from the chest at the same moment and there wasn't enough for both — yours went back in.");
      }
      throw err;
    })
  };
}

// ---- Moving items ----

// From a character's inventory (`char`: the sheet's current copy) into the
// hold. Potions take their bottle along (Section 9.1).
export function depositItem({ campaign, charId, char, shipId, ship, itemId, qty, byName }) {
  const { list: inventory, taken, entry } = takeFromInventory(rawInventory(char), itemId, qty);
  if (!entry) throw new ShipError("That item isn't in your inventory any more.");
  ensureHoldMap(campaign, shipId, ship);
  const charUpdates = { inventory };
  if (entry.type === "potion") charUpdates.bottlesMax = bottlesAfter(char.bottlesMax, -taken);
  const batch = writeBatch(db);
  batch.update(charRef(campaign, charId), charUpdates);
  const [field, value, ...rest] = addPairs(ship, toHoldItem(entry, byName), taken);
  batch.update(shipRef(campaign, shipId), field, value, ...rest);
  return write(batch.commit(), taken);
}

// From the hold into a character's inventory. A potion brings its bottle.
export function takeItem({ campaign, charId, char, shipId, ship, itemId, qty }) {
  const entry = ship.hold.find(i => i.id === itemId);
  if (!entry) throw new ShipError("Someone already took that.");
  ensureHoldMap(campaign, shipId, ship);
  const taken = Math.max(1, Math.min(qtyOf(entry), Math.floor(qty) || 1));
  const charUpdates = { inventory: addToInventory(rawInventory(char), entry, taken) };
  if (entry.type === "potion") charUpdates.bottlesMax = bottlesAfter(char.bottlesMax, taken);
  const batch = writeBatch(db);
  batch.update(charRef(campaign, charId), charUpdates);
  batch.update(shipRef(campaign, shipId), holdPath(itemId, "qty"), increment(-taken));
  return writeThenPrune(batch.commit(), taken, campaign, shipId, taken >= qtyOf(entry));
}

// From one ship's hold to another's (e.g. emptying a captured ship).
export function moveBetweenShips({ campaign, fromShipId, fromShip, toShipId, toShip, itemId, qty }) {
  const entry = fromShip.hold.find(i => i.id === itemId);
  if (!entry) throw new ShipError("That item isn't in the hold any more.");
  ensureHoldMap(campaign, fromShipId, fromShip);
  ensureHoldMap(campaign, toShipId, toShip);
  const moved = Math.max(1, Math.min(qtyOf(entry), Math.floor(qty) || 1));
  const batch = writeBatch(db);
  batch.update(shipRef(campaign, fromShipId), holdPath(itemId, "qty"), increment(-moved));
  const [field, value, ...rest] = addPairs(toShip, entry, moved);
  batch.update(shipRef(campaign, toShipId), field, value, ...rest);
  return writeThenPrune(batch.commit(), moved, campaign, fromShipId, moved >= qtyOf(entry));
}
