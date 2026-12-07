// The device picker's list: iOS simulators (from the helper) and Android AVDs and emulators (from herdr-android list).
//   node --test ios-sim/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { merge, chosen, WARN_16K } from "../mod/devices.js";

const ios = [
  { udid: "B", name: "iPhone SE (3rd generation)", runtime: "iOS-18-3", state: "Shutdown" },
  { udid: "A", name: "iPhone 17 Pro", runtime: "iOS-26-1", state: "Booted" },
];
const android = [
  { avd: "Pixel_9", serial: "emulator-5554", state: "running", grpc: true, name: "Pixel 9", api: 35, pages16k: false },
  { avd: "Big_Pages", serial: null, state: "stopped", grpc: false, name: "Big Pages", api: 37, pages16k: true },
  { avd: "Old_TV", serial: null, state: "stopped", grpc: false, name: "Old TV", api: 34, pages16k: false },
  { avd: null, serial: "emulator-5570", state: "running", grpc: false, name: null, api: null, pages16k: false },
];

test("merge: iOS first, then Android; booted first in each, then by name", () => {
  const list = merge(ios, android);
  assert.deepEqual(list.map((d) => [d.kind, d.name, d.runtime, d.state]), [
    ["ios", "iPhone 17 Pro", "iOS 26.1", "Booted"],
    ["ios", "iPhone SE (3rd generation)", "iOS 18.3", "Shutdown"],
    ["android", "emulator-5570", "Android", "Booted"],
    ["android", "Pixel 9", "Android 15", "Booted"],
    ["android", "Big Pages", "Android 17", "Shutdown"],
    ["android", "Old TV", "Android 14", "Shutdown"],
  ]);
});

test("merge: an Android device's id is prefixed and stable across boots (its AVD, else its serial)", () => {
  const [studio, pixel] = merge([], android);
  assert.deepEqual([pixel.udid, pixel.avd, pixel.serial, pixel.grpc], ["android:Pixel_9", "Pixel_9", "emulator-5554", true]);
  assert.equal(merge([], [{ ...android[0], serial: null, state: "stopped" }])[0].udid, "android:Pixel_9");
  assert.deepEqual([studio.udid, studio.grpc], ["android:emulator-5570", false]);
});

test("merge: a 16 KB-page image says this Mac can't run it", () => {
  const big = merge([], android).find((d) => d.avd === "Big_Pages");
  assert.equal(big.warn, "This Mac can't run this system image (16 KB pages).");
  assert.equal(WARN_16K, big.warn);
  assert.equal(merge([], android).filter((d) => d.warn).length, 1);
});

test("merge: no Android list (herdr-android not installed) or no iOS list (no Xcode) still lists the other", () => {
  assert.deepEqual(merge(ios, null).map((d) => d.udid), ["A", "B"]);
  assert.deepEqual(merge(null, android.slice(0, 1)).map((d) => d.udid), ["android:Pixel_9"]);
  assert.equal(merge(null, null), null, "nothing listed yet");
});

test("chosen: a lone booted device is picked for you, of either kind; two booted ones: none", () => {
  assert.equal(chosen(merge(ios, [])), "A");
  assert.equal(chosen(merge([], android.slice(0, 1))), "android:Pixel_9");
  assert.equal(chosen(merge(ios, android.slice(0, 1))), null);
});
