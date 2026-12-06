/* SAFAREST Intelligence Engine client foundation.
 * This helper records reviewed workflow events; it does not run or train a model.
 */
(function (global) {
  "use strict";

  function getCookie(name) {
    const match = document.cookie.match(new RegExp("(?:^|; )" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : "";
  }

  async function recordEvent(event) {
    if (!event || typeof event !== "object" || Array.isArray(event)) {
      throw new TypeError("SEIE event must be an object");
    }
    const response = await fetch("/api/intelligence/events/", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-CSRFToken": getCookie("csrftoken")
      },
      body: JSON.stringify(event)
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw new Error(result.error || "SEIE event request failed (HTTP " + response.status + ")");
    }
    return result;
  }

  async function health() {
    const response = await fetch("/api/intelligence/health/", { credentials: "same-origin" });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error("SEIE health check failed");
    return result;
  }

  global.SAFARESTIntelligence = Object.freeze({ version: "0.2.0", recordEvent, health });
})(window);
