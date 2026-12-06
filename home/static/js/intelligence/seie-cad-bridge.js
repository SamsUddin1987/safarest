/* SAFAREST Intelligence Engine — CAD feedback bridge 0.2.0.
 * Records completed user operations only. No geometry mutation, polling, or model training.
 */
(function (global) {
    "use strict";

    const MAX_TYPES = 12;

    function entityTypeCounts(objects) {
        const counts = {};
        (Array.isArray(objects) ? objects : []).slice(0, 50000).forEach(function (object) {
            const data = object && object.userData ? object.userData : {};
            const type = String(data.type || data.entityKind || object && object.type || "unknown").slice(0, 40);
            counts[type] = (counts[type] || 0) + 1;
        });
        return Object.entries(counts)
            .sort((a, b) => b[1] - a[1])
            .slice(0, MAX_TYPES)
            .reduce((out, pair) => { out[pair[0]] = pair[1]; return out; }, {});
    }

    function record(operation, details) {
        const api = global.SAFARESTIntelligence;
        if (!api || typeof api.recordEvent !== "function") return Promise.resolve(null);

        const safeDetails = details && typeof details === "object" ? details : {};
        const payload = {
            operation: String(operation || "unknown").slice(0, 64),
            source: "cad_workspace",
            entity_count: Number.isFinite(Number(safeDetails.entity_count))
                ? Math.max(0, Math.min(50000, Number(safeDetails.entity_count))) : 0,
            entity_types: safeDetails.entity_types && typeof safeDetails.entity_types === "object"
                ? safeDetails.entity_types : {},
            metadata: safeDetails.metadata && typeof safeDetails.metadata === "object"
                ? safeDetails.metadata : {}
        };

        return api.recordEvent({
            event_type: "operation",
            task_type: "cad_" + payload.operation.toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 58),
            payload: payload
        }).catch(function (error) {
            // Feedback collection must never interrupt CAD commands.
            console.warn("SAFAREST SEIE: CAD operation event was not recorded.", error);
            return null;
        });
    }

    global.SAFARESTCadFeedback = Object.freeze({
        version: "0.2.0",
        record: record,
        summarizeEntities: entityTypeCounts
    });
    console.info("SAFAREST CAD feedback bridge ready: 0.2.0");
})(window);
