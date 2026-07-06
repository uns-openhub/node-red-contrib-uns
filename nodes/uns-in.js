"use strict";

const { splitTopics, tryParseJson } = require("../lib/uns-common");

module.exports = function (RED) {
  function UnsInNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.unsConfig = RED.nodes.getNode(config.unsConfig);
    node.mqttConnection = RED.nodes.getNode(config.mqttConnection);
    node.inputTopics = splitTopics(config.inputTopics);
    node.instanceName = config.instanceName || ((node.mqttConnection && node.mqttConnection.id) || (node.unsConfig && node.unsConfig.infraConnection && node.unsConfig.infraConnection.id) || node.id);

    if (!node.unsConfig) {
      node.status({ fill: "red", shape: "ring", text: "missing uns-config" });
      return;
    }

    let inputProxy = null;
    let closed = false;
    let statusTimer = null;
    let baseStatus = { fill: "yellow", shape: "ring", text: "connecting" };
    let proxyStatusListener = null;

    const topicMatches = (filter, topic) => {
      const filterParts = String(filter || "").split("/");
      const topicParts = String(topic || "").split("/");
      let fi = 0;
      let ti = 0;

      while (fi < filterParts.length && ti < topicParts.length) {
        const filterPart = filterParts[fi];
        if (filterPart === "#") {
          return true;
        }
        if (filterPart !== "+" && filterPart !== topicParts[ti]) {
          return false;
        }
        fi += 1;
        ti += 1;
      }

      if (fi === filterParts.length && ti === topicParts.length) {
        return true;
      }
      return fi === filterParts.length - 1 && filterParts[fi] === "#";
    };

    const setStatus = (status, resetToReadyAfterMs) => {
      if (statusTimer) {
        clearTimeout(statusTimer);
        statusTimer = null;
      }
      node.status(status);
      if (resetToReadyAfterMs && !closed) {
        statusTimer = setTimeout(() => {
          statusTimer = null;
          if (!closed) {
            node.status(baseStatus);
          }
        }, resetToReadyAfterMs);
      }
    };

    const updateBaseStatus = (status) => {
      baseStatus = status;
      if (!statusTimer && !closed) {
        node.status(baseStatus);
      }
    };

    const handleProxyStatus = (event) => {
      if (!event || event.event !== "t-subscriber-active") {
        return;
      }
      updateBaseStatus(
        event.value
          ? { fill: "green", shape: "dot", text: "active" }
          : { fill: "yellow", shape: "ring", text: "passive" }
      );
    };

    const handleInput = (event) => {
      if (!event) {
        return;
      }
      if (node.inputTopics.length && !node.inputTopics.some((filter) => topicMatches(filter, event.topic || ""))) {
        return;
      }

      const packet = event.packet && typeof event.packet === "object" ? event.packet : null;
      const payload = packet && packet.message ? packet.message : tryParseJson(event.message);
      setStatus({ fill: "green", shape: "dot", text: `received ${event.topic || ""}` }, 3000);
      node.send({
        topic: event.topic,
        payload,
        unsEvent: event,
        unsPacket: packet,
      });
    };

    (async () => {
      try {
        setStatus({ fill: "yellow", shape: "ring", text: "connecting" });
        inputProxy = await node.unsConfig.getProxy({
          instanceName: node.instanceName,
          connectionConfig: node.mqttConnection ? node.mqttConnection.getConnectionConfig() : undefined,
          unsParameters: {
            mqttSubToTopics: node.inputTopics,
          },
        });
        if (closed) {
          return;
        }
        inputProxy.event.on("input", handleInput);
        proxyStatusListener = handleProxyStatus;
        inputProxy.event.on("mqttProxyStatus", proxyStatusListener);
      } catch (error) {
        setStatus({ fill: "red", shape: "ring", text: "connect failed" });
        node.error(error);
      }
    })();

    node.on("close", function close(done) {
      closed = true;
      if (statusTimer) {
        clearTimeout(statusTimer);
        statusTimer = null;
      }
      if (inputProxy && inputProxy.event && typeof inputProxy.event.off === "function") {
        inputProxy.event.off("input", handleInput);
        if (proxyStatusListener) {
          inputProxy.event.off("mqttProxyStatus", proxyStatusListener);
        }
      }
      done();
    });
  }

  RED.nodes.registerType("uns-in", UnsInNode);
};
