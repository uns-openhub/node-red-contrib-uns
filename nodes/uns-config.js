"use strict";

const { loadCore } = require("../lib/core-loader");
const { parseBoolean } = require("../lib/uns-common");

module.exports = function (RED) {
  function UnsConfigNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.name = config.name;
    node.processName = config.processName;
    node.infraConnection = RED.nodes.getNode(config.infraConnection);
    node.instanceMode = config.instanceMode || "force";
    node.handover = parseBoolean(config.handover, false);

    node._core = null;
    node._process = null;
    node._processPromise = null;
    node._proxyCache = new Map();
    node._proxyPromises = new Map();
    node._proxyMeta = new Map();

    node.getCore = async function getCore() {
      if (!node._core) {
        node._core = await loadCore();
      }
      return node._core;
    };

    node.createProcessParameters = function createProcessParameters() {
      const infraConnectionConfig = node.infraConnection ? node.infraConnection.getConnectionConfig() : null;
      return {
        processName: node.processName,
        ...((infraConnectionConfig && infraConnectionConfig.options) || {}),
      };
    };

    node.getInfraConnectionConfig = function getInfraConnectionConfig() {
      if (node.infraConnection) {
        return node.infraConnection.getConnectionConfig();
      }
      return null;
    };

    node.getProcess = async function getProcess() {
      if (node._process) {
        return node._process;
      }
      if (!node._processPromise) {
        node._processPromise = (async () => {
          if (!node.processName) {
            throw new Error("uns-config requires processName.");
          }
          const infraConnectionConfig = node.getInfraConnectionConfig();
          if (!infraConnectionConfig || !infraConnectionConfig.host) {
            throw new Error("uns-config requires an infra MQTT connection.");
          }
          const core = await node.getCore();
          node._process = new core.UnsProxyProcess(infraConnectionConfig.host, node.createProcessParameters());
          return node._process;
        })().finally(() => {
          node._processPromise = null;
        });
      }
      return node._processPromise;
    };

    node.getProxy = async function getProxy(proxyConfig) {
      const connectionConfig = proxyConfig.connectionConfig || node.getInfraConnectionConfig() || {};
      const cacheKey = JSON.stringify({
        instanceName: proxyConfig.instanceName,
        connectionId: connectionConfig.id || null,
        connectionHost: connectionConfig.host || null,
      });

      const requestedTopicsRaw = proxyConfig.unsParameters && proxyConfig.unsParameters.mqttSubToTopics;
      const requestedTopics = Array.isArray(requestedTopicsRaw)
        ? requestedTopicsRaw.filter(Boolean)
        : requestedTopicsRaw
          ? [requestedTopicsRaw]
          : [];

      if (node._proxyCache.has(cacheKey)) {
        const proxy = node._proxyCache.get(cacheKey);
        const meta = node._proxyMeta.get(cacheKey);
        if (proxy && meta && requestedTopics.length) {
          const newTopics = requestedTopics.filter((topic) => !meta.topics.has(topic));
          if (newTopics.length) {
            proxy.subscribeAsync(newTopics);
            newTopics.forEach((topic) => meta.topics.add(topic));
          }
        }
        return proxy;
      }
      if (!node._proxyPromises.has(cacheKey)) {
        node._proxyPromises.set(
          cacheKey,
          (async () => {
            const proc = await node.getProcess();
            const proxyHost = connectionConfig.host;
            if (!proxyHost) {
              throw new Error("A MQTT connection with a host is required.");
            }
            const proxy = await proc.createUnsMqttProxy(
              proxyHost,
              proxyConfig.instanceName,
              node.instanceMode,
              node.handover,
              {
                ...(connectionConfig.options || {}),
                ...(proxyConfig.unsParameters || {}),
              }
            );
            node._proxyCache.set(cacheKey, proxy);
            node._proxyMeta.set(cacheKey, {
              topics: new Set(requestedTopics),
            });
            return proxy;
          })().finally(() => {
            node._proxyPromises.delete(cacheKey);
          })
        );
      }
      return node._proxyPromises.get(cacheKey);
    };

    node.on("close", async function close(done) {
      try {
        for (const proxy of node._proxyCache.values()) {
          if (proxy && typeof proxy.stop === "function") {
            await proxy.stop();
          }
        }
        if (node._process && typeof node._process.shutdown === "function") {
          node._process.shutdown();
        }
      } catch (error) {
        node.warn(`Error while shutting down UNS runtime: ${error.message || error}`);
      } finally {
        node._proxyCache.clear();
        node._proxyPromises.clear();
        node._proxyMeta.clear();
        node._process = null;
        done();
      }
    });
  }

  RED.nodes.registerType("uns-config", UnsConfigNode);
};
