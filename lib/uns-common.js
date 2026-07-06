"use strict";

function parseBoolean(value, fallback) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") {
      return true;
    }
    if (normalized === "false") {
      return false;
    }
  }
  return fallback;
}

function parseInteger(value) {
  if (value === "" || value === undefined || value === null) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function splitTopics(value) {
  if (!value || typeof value !== "string") {
    return [];
  }
  return value
    .split(/\r?\n|,/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function normalizeTlsText(value) {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function pickDefinedFields(source, fieldNames) {
  const output = {};
  for (const field of fieldNames) {
    if (source[field] !== undefined && source[field] !== "") {
      output[field] = source[field];
    }
  }
  return output;
}

function firstDefined(values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== "") {
      return value;
    }
  }
  return undefined;
}

function omitKeys(source, keys) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return source;
  }
  const output = {};
  for (const [key, value] of Object.entries(source)) {
    if (!keys.includes(key)) {
      output[key] = value;
    }
  }
  return output;
}

function tryParseJson(text) {
  if (typeof text !== "string") {
    return text;
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return text;
  }
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return text;
  }
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    return text;
  }
}

module.exports = {
  firstDefined,
  normalizeTlsText,
  omitKeys,
  parseBoolean,
  parseInteger,
  pickDefinedFields,
  splitTopics,
  tryParseJson,
};
