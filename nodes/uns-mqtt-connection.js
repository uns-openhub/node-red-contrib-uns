"use strict";

const { normalizeTlsText, parseBoolean, parseInteger } = require("../lib/uns-common");

module.exports = function (RED) {
  function UnsMqttConnectionNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.name = config.name;
    node.host = config.host;
    node.options = {
      username: node.credentials && node.credentials.username ? node.credentials.username : undefined,
      password: node.credentials && node.credentials.password ? node.credentials.password : undefined,
      mqttSSL: parseBoolean(config.mqttSSL, false),
      rejectUnauthorized: parseBoolean(config.rejectUnauthorized, false),
      clientId: config.clientId || undefined,
      port: parseInteger(config.port),
      protocol: config.protocol || undefined,
      keepalive: parseInteger(config.keepalive),
      clean: parseBoolean(config.clean, undefined),
      connectTimeout: parseInteger(config.connectTimeout),
      reconnectPeriod: parseInteger(config.reconnectPeriod),
      reconnectOnConnackError: parseBoolean(config.reconnectOnConnackError, undefined),
      resubscribe: parseBoolean(config.resubscribe, undefined),
      queueQoSZero: parseBoolean(config.queueQoSZero, undefined),
      ca: node.credentials ? normalizeTlsText(node.credentials.ca) : undefined,
      cert: node.credentials ? normalizeTlsText(node.credentials.cert) : undefined,
      key: node.credentials ? normalizeTlsText(node.credentials.key) : undefined,
      servername: config.servername || undefined,
    };

    node.getConnectionConfig = function getConnectionConfig() {
      return {
        id: node.id,
        host: node.host,
        options: { ...node.options },
      };
    };
  }

  RED.nodes.registerType("uns-mqtt-connection", UnsMqttConnectionNode, {
    credentials: {
      username: { type: "text" },
      password: { type: "password" },
      ca: { type: "text" },
      cert: { type: "text" },
      key: { type: "text" },
    },
  });
};
