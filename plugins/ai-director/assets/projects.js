'use strict';

export function projectRequests(base, core) {
  return (route, method = 'GET', value, signal) => core.api.json(base + route, { method, signal, json: value });
}
