"use strict";

const { loadUnsPacket } = require("../lib/core-loader");
const { omitKeys } = require("../lib/uns-common");

module.exports = function (RED) {
  function UnsOutNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.unsConfig = RED.nodes.getNode(config.unsConfig);
    node.mqttConnection = RED.nodes.getNode(config.mqttConnection);
    node.defaults = {
      instanceName: config.instanceName || ((node.mqttConnection && node.mqttConnection.id) || (node.unsConfig && node.unsConfig.infraConnection && node.unsConfig.infraConnection.id) || node.id),
      topic: config.topic,
      asset: config.asset,
      assetDescription: config.assetDescription,
      objectType: config.objectType,
      objectId: config.objectId,
      virtualGroup: config.virtualGroup,
      attribute: config.attribute,
    };

    if (!node.unsConfig) {
      node.status({ fill: "red", shape: "ring", text: "missing uns-config" });
      return;
    }

    let outputProxy = null;
    let closed = false;
    let unsPacketModulePromise = null;
    let statusTimer = null;
    let baseStatus = { fill: "yellow", shape: "ring", text: "connecting" };
    let proxyStatusListener = null;

    async function getProxy() {
      if (outputProxy) {
        return outputProxy;
      }
      outputProxy = await node.unsConfig.getProxy({
        instanceName: node.defaults.instanceName,
        connectionConfig: node.mqttConnection ? node.mqttConnection.getConnectionConfig() : undefined,
        unsParameters: {},
      });
      return outputProxy;
    }

    async function getUnsPacketModule() {
      if (!unsPacketModulePromise) {
        unsPacketModulePromise = loadUnsPacket();
      }
      return unsPacketModulePromise;
    }

    function normalizeMessageEnvelope(message) {
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        throw new Error("uns-out attribute message must be an object.");
      }

      const hasData = !!message.data;
      const hasTable = !!message.table;
      if (hasData === hasTable) {
        throw new Error("uns-out attribute message must contain exactly one of data or table.");
      }

      const now = new Date().toISOString();
      return {
        ...message,
        ...(hasData
          ? {
              data: {
                ...message.data,
                time: message.data && message.data.time ? message.data.time : now,
              },
            }
          : {}),
        ...(hasTable
          ? {
              table: {
                ...message.table,
                time: message.table && message.table.time ? message.table.time : now,
              },
            }
          : {}),
      };
    }

    function normalizeAttributeEntry(rawEntry, fallbackAttributeName) {
      if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
        throw new Error("uns-out attribute entries must be objects.");
      }

      const attributeName = rawEntry.attribute || fallbackAttributeName;
      if (!attributeName) {
        throw new Error("uns-out requires attribute on each entry or in node config/msg.uns.");
      }

      if (Object.prototype.hasOwnProperty.call(rawEntry, "message")) {
        return {
          ...rawEntry,
          attribute: attributeName,
          message: normalizeMessageEnvelope(rawEntry.message),
        };
      }

      const hasData = !!rawEntry.data;
      const hasTable = !!rawEntry.table;
      if (hasData === hasTable) {
        throw new Error("uns-out requires each attribute entry to contain exactly one of data, table, or message.");
      }

      const now = new Date().toISOString();
      return {
        ...rawEntry,
        attribute: attributeName,
        ...(hasData
          ? {
              data: {
                ...rawEntry.data,
                time: rawEntry.data && rawEntry.data.time ? rawEntry.data.time : now,
              },
            }
          : {}),
        ...(hasTable
          ? {
              table: {
                ...rawEntry.table,
                time: rawEntry.table && rawEntry.table.time ? rawEntry.table.time : now,
              },
            }
          : {}),
      };
    }

    function resolvePublishContext(msg) {
      const payload = msg.payload;
      const payloadObject = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null;
      const unsMessage = msg.uns && typeof msg.uns === "object" && !Array.isArray(msg.uns) ? msg.uns : null;

      const topic = (unsMessage && unsMessage.topic) || node.defaults.topic;
      const asset = (unsMessage && unsMessage.asset) || node.defaults.asset;
      const assetDescription =
        unsMessage && Object.prototype.hasOwnProperty.call(unsMessage, "assetDescription")
          ? unsMessage.assetDescription
          : node.defaults.assetDescription;
      const objectType = (unsMessage && unsMessage.objectType) || node.defaults.objectType;
      const objectId = (unsMessage && unsMessage.objectId) || node.defaults.objectId;
      const virtualGroup =
        unsMessage && Object.prototype.hasOwnProperty.call(unsMessage, "virtualGroup")
          ? unsMessage.virtualGroup
          : node.defaults.virtualGroup;
      const attributeName = (unsMessage && unsMessage.attribute) || node.defaults.attribute;

      if (!topic || !asset || !objectType || !objectId) {
        throw new Error("uns-out requires topic, asset, objectType, and objectId from node config or msg.uns overrides.");
      }

      let attributeEntries;

      if (Array.isArray(payload)) {
        attributeEntries = payload.map((entry) => normalizeAttributeEntry(entry, attributeName));
      } else if (payloadObject && Array.isArray(payloadObject.attributes)) {
        attributeEntries = payloadObject.attributes.map((entry) => normalizeAttributeEntry(entry, attributeName));
      } else {
        if (!payloadObject) {
          throw new Error("uns-out requires msg.payload to be an object with data/table, an array of attribute entries, or an object with attributes array.");
        }

        if (Object.prototype.hasOwnProperty.call(payloadObject, "message")) {
          throw new Error("uns-out does not accept msg.payload.message at root. Pass msg.payload.data, msg.payload.table, or attribute entries.");
        }

        const attributePayload = omitKeys(payloadObject, [
          "topic",
          "asset",
          "assetDescription",
          "objectType",
          "objectId",
          "virtualGroup",
          "attribute",
        ]);

        attributeEntries = [normalizeAttributeEntry(attributePayload, attributeName)];
      }

      return {
        topic,
        asset,
        assetDescription,
        objectType,
        objectId,
        virtualGroup,
        attribute: attributeName,
        attributeEntries,
        request: {
          topic,
          asset,
          assetDescription,
          objectType,
          objectId,
          virtualGroup,
          attributes: attributeEntries.length === 1 ? attributeEntries[0] : attributeEntries,
        },
      };
    }

    function buildPublishTopic(topic, asset, objectType, objectId, attribute) {
      const normalizedTopic = topic.endsWith("/") ? topic : `${topic}/`;
      return {
        normalizedTopic,
        publishTopic: `${normalizedTopic}${asset ? `${asset}/` : ""}${objectType ? `${objectType}/` : ""}${objectId ? `${objectId}/` : ""}${attribute}`,
      };
    }

    function snapshotProxyState(proxy, normalizedTopic, publishTopic) {
      const currentSequenceIdMap = proxy && proxy.currentSequenceId;
      const lastValuesMap = proxy && proxy.lastValues;
      const lastValueEntry =
        lastValuesMap && typeof lastValuesMap.get === "function" ? lastValuesMap.get(publishTopic) : undefined;

      return {
        sequenceId:
          currentSequenceIdMap && typeof currentSequenceIdMap.get === "function"
            ? currentSequenceIdMap.get(normalizedTopic) ?? 0
            : 0,
        lastValueEntry: lastValueEntry
          ? {
              timestamp:
                lastValueEntry.timestamp instanceof Date
                  ? new Date(lastValueEntry.timestamp.getTime())
                  : new Date(lastValueEntry.timestamp),
              value: lastValueEntry.value,
              uom: lastValueEntry.uom,
            }
          : null,
        };
    }

    function buildMessageEnvelope(attributeEntry) {
      if (attributeEntry.message) {
        return attributeEntry.message;
      }
      if (attributeEntry.data) {
        return {
          data: attributeEntry.data,
          ...(attributeEntry.createdAt ? { createdAt: attributeEntry.createdAt } : {}),
          ...(attributeEntry.expiresAt ? { expiresAt: attributeEntry.expiresAt } : {}),
        };
      }
      return {
        table: attributeEntry.table,
        ...(attributeEntry.createdAt ? { createdAt: attributeEntry.createdAt } : {}),
        ...(attributeEntry.expiresAt ? { expiresAt: attributeEntry.expiresAt } : {}),
      };
    }

    async function buildForwardedPacket(attributeEntry, publishState) {
      const { UnsPacket } = await getUnsPacketModule();
      const message = buildMessageEnvelope(attributeEntry);
      const packet = await UnsPacket.unsPacketFromUnsMessage(message);
      packet.sequenceId = publishState.sequenceId;

      if (message.data && publishState.lastValueEntry) {
        const currentTime = new Date(message.data.time);
        const interval = currentTime.getTime() - publishState.lastValueEntry.timestamp.getTime();
        if (Number.isFinite(interval)) {
          packet.interval = interval;
        }
      }

      return packet;
    }

    function setStatus(status, resetToReadyAfterMs) {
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
    }

    function updateBaseStatus(status) {
      baseStatus = status;
      if (!statusTimer && !closed) {
        node.status(baseStatus);
      }
    }

    function handleProxyStatus(event) {
      if (!event || event.event !== "t-publisher-active") {
        return;
      }
      updateBaseStatus(
        event.value
          ? { fill: "green", shape: "dot", text: "active" }
          : { fill: "yellow", shape: "ring", text: "passive" }
      );
    }

    node.on("input", async function onInput(msg, send, done) {
      try {
        if (closed) {
          done();
          return;
        }
        setStatus({ fill: "yellow", shape: "ring", text: "publishing" });
        const proxy = await getProxy();
        const context = resolvePublishContext(msg);
        const publishLocations = context.attributeEntries.map((attributeEntry) =>
          buildPublishTopic(context.topic, context.asset, context.objectType, context.objectId, attributeEntry.attribute)
        );
        const publishStates = publishLocations.map((publishLocation, index) => {
          const baseState = snapshotProxyState(proxy, publishLocation.normalizedTopic, publishLocation.publishTopic);
          return {
            ...baseState,
            sequenceId: baseState.sequenceId + index,
          };
        });
        await proxy.publishMqttMessage(context.request);
        const forwardedMessages = await Promise.all(
          context.attributeEntries.map(async (attributeEntry, index) => {
            const publishLocation = publishLocations[index];
            const packet = await buildForwardedPacket(attributeEntry, publishStates[index]);
            return {
              ...msg,
              topic: publishLocation.publishTopic,
              payload: packet,
              uns: {
                topic: context.topic,
                asset: context.asset,
                assetDescription: context.assetDescription,
                objectType: context.objectType,
                objectId: context.objectId,
                virtualGroup:
                  Object.prototype.hasOwnProperty.call(attributeEntry, "virtualGroup")
                    ? attributeEntry.virtualGroup
                    : context.virtualGroup,
                attribute: attributeEntry.attribute,
                publishTopic: publishLocation.publishTopic,
              },
            };
          })
        );
        setStatus(
          {
            fill: "green",
            shape: "dot",
            text:
              forwardedMessages.length === 1
                ? `published ${forwardedMessages[0].topic}`
                : `published ${forwardedMessages.length} attributes`,
          },
          3000
        );
        send(forwardedMessages.length === 1 ? forwardedMessages[0] : [forwardedMessages]);
        done();
      } catch (error) {
        setStatus({ fill: "red", shape: "ring", text: "publish failed" });
        done(error);
      }
    });

    (async () => {
      try {
        setStatus({ fill: "yellow", shape: "ring", text: "connecting" });
        const proxy = await getProxy();
        if (closed) {
          return;
        }
        proxyStatusListener = handleProxyStatus;
        proxy.event.on("mqttProxyStatus", proxyStatusListener);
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
      if (outputProxy && outputProxy.event && proxyStatusListener && typeof outputProxy.event.off === "function") {
        outputProxy.event.off("mqttProxyStatus", proxyStatusListener);
      }
      done();
    });
  }

  RED.nodes.registerType("uns-out", UnsOutNode);
};
