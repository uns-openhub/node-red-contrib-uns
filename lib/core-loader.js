"use strict";

let corePromise;
let unsPacketPromise;

async function loadCore() {
  if (!corePromise) {
    corePromise = import("@uns-kit/core");
  }
  return corePromise;
}

async function loadUnsPacket() {
  if (!unsPacketPromise) {
    unsPacketPromise = import("@uns-kit/core/uns/uns-packet.js");
  }
  return unsPacketPromise;
}

module.exports = {
  loadCore,
  loadUnsPacket,
};
