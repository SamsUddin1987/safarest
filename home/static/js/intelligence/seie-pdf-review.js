/* SAFAREST SEIE 0.3.0 — explicit PDF geometry recognition review.
 * Reads selected imported-PDF entity metadata only. Does not mutate CAD entities,
 * geometry, selection, Undo/Redo, project files, or train a model.
 */
(function (global) {
  "use strict";

  const VERSION = "0.3.0";
  const MAX_REVIEW_ENTITIES = 200;
  const ALLOWED_CLASSES = new Set([
    "circle", "arc", "line", "polyline", "dashed_line",
    "dotted_line", "center_line", "hidden_line", "continuous_line",
    "text", "other"
  ]);

  function selectedPdfEntities() {
    try {
      const context = global.CAD && global.CAD.createContext
        ? global.CAD.createContext() : null;
      const selected = context && context.getSelectedObjects
        ? context.getSelectedObjects() : [];
      return (Array.isArray(selected) ? selected : []).filter(function (entity) {
        const data = entity && entity.userData ? entity.userData : {};
        return !!(data.pdfSource || data.importedPDF || data.pdfSourceFileKey);
      }).slice(0, MAX_REVIEW_ENTITIES);
    } catch (error) {
      console.warn("SAFAREST PDF review: unable to read CAD selection.", error);
      return [];
    }
  }

  function describeEntity(entity) {
    const data = entity && entity.userData ? entity.userData : {};
    const geometry = entity && entity.geometry ? entity.geometry : null;
    const position = geometry && geometry.attributes && geometry.attributes.position;
    const dash = Array.isArray(data.pdfDashPattern) ? data.pdfDashPattern.slice(0, 16) : [];
    return {
      entity_ref: String(entity && entity.uuid || "").slice(0, 128),
      source_ref: String(data.pdfSourceFileKey || "").slice(0, 255),
      detected_class: String(data.pdfRecognition || data.type || entity && entity.type || "unknown").slice(0, 64),
      linetype: String(data.pdfLinetype || "unknown").slice(0, 64),
      dash_pattern: dash,
      source_point_count: Number.isFinite(Number(data.pdfSourcePointCount))
          ? Number(data.pdfSourcePointCount)
          : (Array.isArray(data.pdfSourcePoints)
              ? data.pdfSourcePoints.length
              : 0),
      vertex_count: position && Number.isFinite(position.count) ? position.count : null,
      layer: String(data.layerName || data.layer || "").slice(0, 128)
    };
  }

  function getSelectedSummary() {
    const entities = selectedPdfEntities();
    return {
      version: VERSION,
      selected_pdf_entity_count: entities.length,
      entities: entities.map(describeEntity)
    };
  }

  async function submitReview(decision, options) {
    const api = global.SAFARESTIntelligence;
    if (!api || typeof api.recordEvent !== "function") {
      throw new Error("SAFAREST Intelligence client is not loaded.");
    }
    const entities = selectedPdfEntities();
    if (!entities.length) {
      throw new Error("Select at least one imported PDF entity before submitting a review.");
    }

    const opts = options && typeof options === "object" ? options : {};
    const correctedClass = String(opts.corrected_class || "").trim().toLowerCase();
    const note = String(opts.note || opts.reason || "").trim().slice(0, 500);

    if (decision === "correction" && !ALLOWED_CLASSES.has(correctedClass)) {
      throw new Error("Provide corrected_class from: " + Array.from(ALLOWED_CLASSES).join(", "));
    }
    if (decision === "rejection" && !note) {
      throw new Error("Provide a short reason when rejecting recognition.");
    }

    const records = entities.map(describeEntity);
    const sourceRefs = Array.from(new Set(records.map(x => x.source_ref).filter(Boolean)));
    const payload = {
      schema: "safarest.pdf_geometry_review.v1",
      decision: decision,
      source: "cad_workspace_selection",
      entity_count: records.length,
      entities: records,
      note: note
    };
    if (decision === "correction") payload.corrected_class = correctedClass;

    const result = await api.recordEvent({
      event_type: decision,
      task_type: "pdf_geometry_recognition",
      source_ref: sourceRefs.length === 1 ? sourceRefs[0] : "",
      entity_ref: records.length === 1 ? records[0].entity_ref : "",
      payload: payload
    });
    return {
      ok: true,
      version: VERSION,
      decision: decision,
      reviewed_entity_count: records.length,
      event_id: result.event_id,
      review_status: result.review_status,
      message: result.message
    };
  }

  global.SAFARESTPdfReview = Object.freeze({
    version: VERSION,
    selected: getSelectedSummary,
    approveSelected: function () { return submitReview("approval"); },
    correctSelected: function (correctedClass, note) {
      return submitReview("correction", { corrected_class: correctedClass, note: note || "" });
    },
    rejectSelected: function (reason) {
      return submitReview("rejection", { reason: reason || "" });
    }
  });
})(window);
