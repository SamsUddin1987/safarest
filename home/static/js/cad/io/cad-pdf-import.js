/* SAFAR EDGE — PDF vector import with PDF-faithful editable text sprites. */
(function (global) {
    'use strict';

    function setStatus(message, error) {
        const el = document.getElementById('cad-file-status');
        if (el) { el.textContent = message; el.style.color = error ? '#ff7777' : '#9ee7d8'; }
    }
    function getCookie(name) {
        const match = document.cookie.match(new RegExp('(^| )' + name + '=([^;]+)'));
        return match ? decodeURIComponent(match[2]) : '';
    }
    function getCurrentImportLayer() {
        try {
            if (global.CAD && global.CAD.Dimension && typeof global.CAD.Dimension.getCurrentLayer === 'function')
                return global.CAD.Dimension.getCurrentLayer() || '0';
        } catch (_) {}
        return '0';
    }
    function pdfColorToHex(value, fallback = 0xffffff) {
        if (typeof value === 'string') {
            const text = value.trim();
            if (/^#[0-9a-f]{6}$/i.test(text)) return Number.parseInt(text.slice(1), 16);
            if (/^0x[0-9a-f]{6}$/i.test(text)) return Number.parseInt(text.slice(2), 16);
            if (/^[0-9a-f]{6}$/i.test(text)) return Number.parseInt(text, 16);
        }
        if (Number.isFinite(Number(value))) {
            const n = Number(value);
            if (n >= 0 && n <= 0xffffff) return Math.round(n) & 0xffffff;
        }
        return fallback;
    }
    function pdfLineMaterial(item) {
        const sourceColor = pdfColorToHex(item.color);
        const color = pdfDisplayColorFromSource(sourceColor);
        const name = String(item.linetype || 'Continuous').toLowerCase();
        let material;
        if (
            !item.physicalDashSegments &&
            (
                name === 'dashed' ||
                name === 'hidden' ||
                name === 'center' ||
                name === 'dotted'
            )
        ) {
            const patterns = {
                dashed: [8, 4], hidden: [4, 3], center: [12, 3], dotted: [1, 3]
            };
            const pattern = patterns[name];
            material = new THREE.LineDashedMaterial({
                color, dashSize: pattern[0], gapSize: pattern[1],
                transparent: false, depthTest: true, depthWrite: false,
                toneMapped: false
            });
        } else {
            material = new THREE.LineBasicMaterial({
                color, transparent: false, depthTest: true,
                depthWrite: false, toneMapped: false
            });
        }
        return material;
    }
    function makePdfPathEntity(item, targetLayer, sourceKey) {
        const isCircle = item.kind === 'circle';
        const isArc = item.kind === 'arc';
        let points;
        if (isCircle || isArc) {
            const center = item.center || { x: 0, y: 0, z: 0 };
            const radius = Math.max(0, Number(item.radius) || 0);
            const start = isArc ? Number(item.startAngle) || 0 : 0;
            const sweep = isArc ? Math.max(0, Math.min(Math.PI * 2, Number(item.sweep) || 0)) : Math.PI * 2;
            const direction = isArc && Number(item.direction) < 0 ? -1 : 1;
            const segments = Math.max(isCircle ? 64 : 8, Math.ceil(sweep / (Math.PI * 2) * 96));
            points = [];
            for (let i = 0; i <= segments; i++) {
                const angle = start + direction * sweep * (i / segments);
                points.push(new THREE.Vector3(
                    Number(center.x) + Math.cos(angle) * radius,
                    Number(center.y) + Math.sin(angle) * radius, 0));
            }
        } else if (
            item.kind === 'multiline' &&
            Array.isArray(item.segments)
        ) {

            points = [];

            item.segments.forEach(segment => {

                if (!Array.isArray(segment) || segment.length !== 2) {
                    return;
                }

                segment.forEach(p => {

                    points.push(
                        new THREE.Vector3(
                            Number(p.x),
                            Number(p.y),
                            Number(p.z) || 0
                        )
                    );

                });

            });

        } else {

            points = (item.points || []).map(
                p => new THREE.Vector3(
                    Number(p.x),
                    Number(p.y),
                    0
                )
            );

        }
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        const color = pdfColorToHex(item.color);
        const displayColor = pdfDisplayColorFromSource(color);
        const isNativeLine = item.kind === 'line' && points.length === 2;
        const cadObject = item.kind === 'multiline'
            ? new THREE.LineSegments(
                geometry,
                pdfLineMaterial(item)
            )
            : new THREE.Line(
                geometry,
                pdfLineMaterial(item)
            );
        const centerVector = (isCircle || isArc)
            ? new THREE.Vector3(Number(item.center.x), Number(item.center.y), Number(item.center.z) || 0) : null;
        cadObject.userData = {
            type: isCircle ? 'circle' :
                (isNativeLine ? 'line' : 'polyline'),

            entityKind: item.kind === 'multiline'
                ? 'pdf-multiline'
                : (
                    isCircle ? 'circle' :
                    (isNativeLine ? 'line' : 'polyline')
                ),

            pdfMultiSegment: item.kind === 'multiline',

            pdfPhysicalDashSegments: !!item.physicalDashSegments,

            pdfSourceFragmentCount: Math.max(
                0,
                Number(item.sourceFragmentCount) || 0
            ),
            curveType: isArc ? 'arc' : undefined,
            workPlane: 'XY',
            points: (
                isNativeLine ||
                isCircle ||
                item.kind === 'multiline'
            )
                ? undefined
                : points.map(p => ({
                    x: p.x,
                    y: p.y,
                    z: p.z
                })),
            closed: isCircle || !!item.closed,
            isClosed: isCircle || !!item.closed,
            center: centerVector || undefined,
            radius: (isCircle || isArc) ? Number(item.radius) : undefined,
            arcData: isArc ? { center: { x: centerVector.x, y: centerVector.y, z: centerVector.z },
                radius: Number(item.radius), startAngle: Number(item.startAngle) || 0,
                sweep: Number(item.sweep) || 0, direction: Number(item.direction) < 0 ? -1 : 1,
                axesU: { x: 1, y: 0, z: 0 }, axesV: { x: 0, y: 1, z: 0 },
                workPlane: 'XY', sourceType: 'arc' } : undefined,
            originalColor: color, pdfSourceColor: color, pdfDisplayColor: displayColor,
            colorMode: 'TrueColor', layer: targetLayer, layerName: targetLayer,
            pdfSource: true, importedPDF: true,
            pdfLinetype: item.linetype || 'Continuous',
            pdfDashPattern: Array.isArray(item.dashPattern) ? item.dashPattern.slice() : [],
            pdfSourceWidth: Number(item.sourceWidth) || 0,
            pdfSourcePointCount: Number.isFinite(Number(item.sourcePointCount))
                ? Math.max(0, Math.floor(Number(item.sourcePointCount)))
                : (Array.isArray(item.sourcePoints)
                    ? item.sourcePoints.length
                    : 0),
            pdfSourceFileKey: sourceKey || null,

            pdfRecognition: item.kind === 'multiline'
                ? 'disconnected-dash-fragments'
                : (
                    isCircle
                        ? 'circle-fit'
                        : (isArc ? 'arc-fit' : 'unchanged')
                )
        };
        if (cadObject.material && cadObject.material.isLineDashedMaterial &&
            typeof cadObject.computeLineDistances === 'function') cadObject.computeLineDistances();
        return cadObject;
    }
    const PDF_IMPORT_VERSION = '20261223-pdf04-deferred-stream-progress-1';
    const loadedPdfFontFamilies = new Set();
    let lastImportStats = { ready: true, version: PDF_IMPORT_VERSION, status: 'idle', displayMode: 'dark-background-adaptive', sourceColorPreserved: true };
    function pdfDisplayColorFromSource(sourceHex) {
        const color = Number(sourceHex) >>> 0;
        const r = (color >> 16) & 255, g = (color >> 8) & 255, b = color & 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        // Imported PDFs commonly use black/near-black strokes on a white page.
        // SAFAR EDGE's dark model-space needs a display-only contrast transform;
        // the exact source RGB remains stored in userData for fidelity/export.
        if (max - min <= 18) {
            if (luminance < 0.38) return 0xd7dce2;
            if (luminance < 0.62) return 0xb8c1ca;
            return color;
        }
        if (luminance < 0.20) {
            return (Math.min(255, Math.round(r * 1.65 + 24)) << 16) |
                (Math.min(255, Math.round(g * 1.65 + 24)) << 8) |
                Math.min(255, Math.round(b * 1.65 + 24));
        }
        return color;
    }
    async function loadEmbeddedPdfFonts(fontAssets) {
        if (!fontAssets || typeof fontAssets !== 'object' || typeof FontFace === 'undefined') return;
        const jobs = Object.entries(fontAssets).map(async ([family, asset]) => {
            if (!asset || !asset.data || loadedPdfFontFamilies.has(family)) return;
            try {
                const mime = asset.format === 'opentype' ? 'font/otf' : 'font/ttf';
                const face = new FontFace(family, `url(data:${mime};base64,${asset.data})`);
                await face.load();
                document.fonts.add(face);
                loadedPdfFontFamilies.add(family);
            } catch (error) {
                console.warn('SAFAR EDGE: embedded PDF font could not be loaded:', family, error);
            }
        });
        await Promise.all(jobs);
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
    }
    function safeFontName(value) {
        let name = String(value || 'Arial').replace(/["'\\]/g, '').trim();
        if (loadedPdfFontFamilies.has(name)) return name;
        const compact = name.replace(/[-_, ]/g, '').toLowerCase();
        if (/^(arialmt|arialboldmt|arialitalicmt|arialbolditalicmt|helvetica|helveticabold|helveticaoblique)$/.test(compact)) return 'Arial';
        if (/^(timesnewromanpsmt|timesnewroman|timesroman|timesnewromanps)/.test(compact)) return 'Times New Roman';
        if (/^(couriernewpsmt|courier|couriernew)/.test(compact)) return 'Courier New';
        if (/^(symbol|zapfdingbats)/.test(compact)) return 'Arial';
        return name || 'Arial';
    }
    function makeTextCanvas(text, fontPx, fontFamily, weight, style, rasterScale, boxWidth, boxHeight, textColor) {
        const canvas = document.createElement('canvas');
        const initial = canvas.getContext('2d');
        if (!initial) return null;
        const px = Math.max(0.25, Math.min(512, Number(fontPx) || 10));
        const scale = Math.max(4, Math.min(8, Number(rasterScale) || 4));
        const font = `${style || 'normal'} ${weight || 'normal'} ${px * scale}px "${fontFamily}"`;
        initial.font = font;
        const metrics = initial.measureText(String(text));

        // The PDF span bbox is the visible world-space rectangle. Make the
        // backing canvas use that same aspect ratio; do not add padding and
        // then squeeze the padded glyphs into the PDF bbox (the old V8.2 bug).
        const targetWidth = Math.max(0.1, Number(boxWidth) || (metrics.width / scale));
        const targetHeight = Math.max(0.1, Number(boxHeight) || px);
        canvas.width = Math.max(8, Math.ceil(targetWidth * scale));
        canvas.height = Math.max(8, Math.ceil(targetHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.font = font;
        ctx.fillStyle = '#' + pdfDisplayColorFromSource(pdfColorToHex(textColor)).toString(16).padStart(6, '0');
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.imageSmoothingEnabled = true;
        const ascent = Number(metrics.actualBoundingBoxAscent) || (px * scale * 0.8);
        const descent = Number(metrics.actualBoundingBoxDescent) || (px * scale * 0.2);
        const baselineY = (canvas.height + ascent - descent) / 2;
        // maxWidth prevents fallback fonts from overflowing the original PDF
        // span width. Centre the actual glyph ink vertically inside its bbox.
        ctx.fillText(String(text), canvas.width / 2, baselineY, Math.max(1, canvas.width - 1));
        return { canvas, metrics, rasterScale: scale, width: targetWidth, height: targetHeight };
    }
    function makeTexture(canvas) {
        const texture = new THREE.CanvasTexture(canvas);
        texture.generateMipmaps = true;
        texture.minFilter = THREE.LinearMipmapLinearFilter || THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.anisotropy = Math.min(8, (global.CAD && global.CAD.createContext
            ? global.CAD.createContext().getRenderer().capabilities.getMaxAnisotropy() : 1) || 1);
        if ('colorSpace' in texture && THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
        else if ('encoding' in texture && THREE.sRGBEncoding !== undefined) texture.encoding = THREE.sRGBEncoding;
        texture.needsUpdate = true;
        return texture;
    }
    function makePdfText(item, context, targetLayer, existingSprite, sourceKey) {
        const fontPx = Math.max(0.25, Math.min(512, Number(item.height) || 10));
        const font = safeFontName(item.font);
        const weight = loadedPdfFontFamilies.has(font) ? 'normal' : (item.fontWeight || ((Number(item.fontFlags) & 16) ? 'bold' : 'normal'));
        const style = loadedPdfFontFamilies.has(font) ? 'normal' : (item.fontStyle || ((Number(item.fontFlags) & 2) ? 'italic' : 'normal'));
        const rasterScale = 4;
        const width = Math.max(0.1, Number(item.width) || 0.1);
        const height = Math.max(0.1, Number(item.textHeight) || fontPx);
        const rendered = makeTextCanvas(item.text, fontPx, font, weight, style, rasterScale, width, height, item.color);
        if (!rendered) return null;
        const texture = makeTexture(rendered.canvas);
        const x = Number(item.x) || 0; // PDF extractor supplies bbox centre
        const y = Number(item.y) || 0;
        const sprite = existingSprite || new THREE.Sprite(new THREE.SpriteMaterial({
            map: texture, color: 0xffffff, transparent: true, opacity: 1,
            depthTest: false, depthWrite: false, toneMapped: false, alphaTest: 0.005
        }));
        if (existingSprite) {
            const oldTexture = sprite.material && sprite.material.map;
            if (!sprite.material) sprite.material = new THREE.SpriteMaterial({ map: texture, transparent: true, color: 0xffffff });
            else {
                sprite.material.map = texture;
                sprite.material.color.setHex(0xffffff);
                sprite.material.transparent = true;
                sprite.material.opacity = 1;
                sprite.material.toneMapped = false;
                sprite.material.depthTest = false;
                sprite.material.depthWrite = false;
                sprite.material.needsUpdate = true;
            }
            if (oldTexture && oldTexture !== texture) oldTexture.dispose();
        }
        // Use the PDF span bbox, not browser measureText(), for world geometry.
        sprite.position.set(x, y, 0.2);
        sprite.scale.set(width, height, 1);
        sprite.rotation.z = Number(item.rotation) || 0;
        sprite.renderOrder = 20;
        sprite.userData = Object.assign({}, sprite.userData || {}, {
            type: 'text', entityKind: 'text', text: String(item.text),
            insertionX: x - width / 2, pdfTextWidth: width, pdfTextHeight: height,
            fontSize: fontPx, fontFamily: font,
            pdfOriginalFontName: String(item.font || font),
            fontWeight: weight, fontStyle: style, pdfFontFlags: Number(item.fontFlags) || 0,
            pdfTextRasterScale: rasterScale, pdfTextRotation: sprite.rotation.z,
            pdfTextBBox: Array.isArray(item.bbox) ? item.bbox.slice() : null,
            layer: targetLayer || sprite.userData.layer || getCurrentImportLayer(),
            layerName: targetLayer || sprite.userData.layerName || getCurrentImportLayer(),
            originalColor: pdfColorToHex(item.color), pdfSourceColor: pdfColorToHex(item.color),
            pdfDisplayColor: pdfDisplayColorFromSource(pdfColorToHex(item.color)),
            colorMode: 'TrueColor', importedPDF: true, pdfSource: true,
            pdfSourceFileKey: sourceKey || (sprite.userData && sprite.userData.pdfSourceFileKey) || null
        });
        if (!existingSprite) context.addEntity(sprite);
        if (global.CAD.Dimension && typeof global.CAD.Dimension.applyLayerState === 'function')
            global.CAD.Dimension.applyLayerState(sprite);
        if (sprite.material) {
            sprite.material.color.setHex(0xffffff);
            sprite.material.opacity = 1;
            sprite.material.toneMapped = false;
            sprite.material.depthTest = false;
            sprite.material.depthWrite = false;
            sprite.material.needsUpdate = true;
        }
        return sprite;
    }
    function matchExistingPdfText(context, incomingText) {
        const objects = context.getObjects ? context.getObjects() : [];
        const existing = objects.filter(o => o && o.isSprite && o.userData &&
            o.userData.importedPDF && o.userData.type === 'text');
        if (!incomingText.length || existing.length !== incomingText.length) return null;
        const counts = new Map();
        incomingText.forEach(item => counts.set(item.text, (counts.get(item.text) || 0) + 1));
        for (const sprite of existing) {
            const key = String(sprite.userData.text || '');
            const count = counts.get(key) || 0;
            if (!count) return null;
            counts.set(key, count - 1);
        }
        for (const value of counts.values()) if (value !== 0) return null;
        const unused = existing.slice();
        const matches = new Map();
        incomingText.forEach(item => {
            const tx = Number(item.x);
            const ty = Number(item.y);
            let bestIndex = -1, bestDistance = Infinity;
            for (let i = 0; i < unused.length; i++) {
                const sprite = unused[i];
                if (String(sprite.userData.text || '') !== String(item.text)) continue;
                const dx = sprite.position.x - tx, dy = sprite.position.y - ty;
                const distance = dx * dx + dy * dy;
                if (distance < bestDistance) { bestDistance = distance; bestIndex = i; }
            }
            if (bestIndex >= 0) matches.set(item, unused.splice(bestIndex, 1)[0]);
        });
        return matches.size === incomingText.length ? matches : null;
    }
    function redrawImportedText(sprite, value) {
        const data = sprite && sprite.userData;
        if (!data || data.type !== 'text') return false;
        const fontPx = Math.max(0.25, Math.min(512, Number(data.fontSize) || 10));
        const font = safeFontName(data.fontFamily);
        const estimatedWidth = Math.max(0.1, Number(data.pdfTextWidth) || Number(sprite.scale.x) || 0.1);
        const textMetricsCanvas = document.createElement('canvas');
        const textMetricsContext = textMetricsCanvas.getContext('2d');
        textMetricsContext.font = `${data.fontStyle || 'normal'} ${data.fontWeight || 'normal'} ${fontPx * (data.pdfTextRasterScale || 4)}px "${font}"`;
        const estimatedNewWidth = Math.max(0.1, textMetricsContext.measureText(String(value)).width / (data.pdfTextRasterScale || 4));
        const rendered = makeTextCanvas(value, fontPx, font, data.fontWeight, data.fontStyle, data.pdfTextRasterScale || 4, estimatedNewWidth || estimatedWidth, Number(data.pdfTextHeight) || fontPx, data.pdfSourceColor ?? data.originalColor);
        if (!rendered) return false;
        const texture = makeTexture(rendered.canvas);
        const oldTexture = sprite.material && sprite.material.map;
        if (!sprite.material) sprite.material = new THREE.SpriteMaterial({ map: texture, transparent: true, color: 0xffffff });
        else {
            sprite.material.map = texture;
            sprite.material.color.setHex(0xffffff);
            sprite.material.transparent = true;
            sprite.material.opacity = 1;
            sprite.material.toneMapped = false;
            sprite.material.depthTest = false;
            sprite.material.depthWrite = false;
            sprite.material.needsUpdate = true;
        }
        if (oldTexture && oldTexture !== texture) oldTexture.dispose();
        const width = Math.max(0.1, rendered.width || rendered.metrics.width / rendered.rasterScale);
        const insertionX = Number(data.insertionX ?? (sprite.position.x - sprite.scale.x / 2));
        const height = Math.max(0.1, Number(data.pdfTextHeight) || fontPx);
        sprite.position.x = insertionX + width / 2;
        sprite.scale.set(width, height, 1);
        sprite.renderOrder = 20;
        data.text = String(value);
        data.insertionX = insertionX;
        data.pdfTextWidth = width;
        data.pdfTextHeight = height;
        data.fontFamily = font;
        if (global.CAD && global.CAD.Dimension && typeof global.CAD.Dimension.applyLayerState === 'function')
            global.CAD.Dimension.applyLayerState(sprite);
        if (global.SafarEdgeProjectFiles) global.SafarEdgeProjectFiles.markDirty();
        return true;
    }
    function editText(sprite) {
        if (!sprite || !sprite.userData || sprite.userData.type !== 'text') return false;
        const current = String(sprite.userData.text || '');
        const value = global.prompt('Edit CAD text:', current);
        if (value === null) return false;
        if (!value.length) {
            if (!global.confirm('The text is empty. Delete this text object?')) return false;
            global.CAD.createContext().removeEntity(sprite);
            return true;
        }
        const ctx = global.CAD.createContext();
        const before = ctx.captureObjects ? ctx.captureObjects([sprite]) : null;
        const ok = redrawImportedText(sprite, value);
        if (ok && before && ctx.recordModify) ctx.recordModify([sprite], before);
        return ok;
    }
    function nextFrame() {
        return new Promise(resolve => {
            // Do not make PDF import dependent on animation-frame rendering.
            // requestAnimationFrame can be heavily throttled in background tabs.
            setTimeout(resolve, 0);
        });
    }
    async function renderPdfEntities(data) {
        if (!global.CAD || !global.THREE) throw new Error('CAD engine is not ready.');
        if (!data || !Array.isArray(data.entities)) throw new Error('The PDF importer returned invalid data.');
        await loadEmbeddedPdfFonts(data.fontAssets);
        const context = global.CAD.createContext();
        let pathCount = 0, textCount = 0, processed = 0;
        const entities = data.entities;
        const targetLayer = getCurrentImportLayer();
        const incomingText = entities.filter(item => item.kind === 'text' && item.text);
        const existingTextMatches = matchExistingPdfText(context, incomingText);
        const repairingText = !!existingTextMatches;
        const existingObjects = context.getObjects ? context.getObjects() : [];
        const existingPdfPathCount = existingObjects.filter(o => o && o.userData &&
            o.userData.pdfSource &&
            (['line', 'polyline', 'circle', 'arc'].includes(o.userData.type))).length;
        const repairingExistingPdf = repairingText && existingPdfPathCount > 0;
        // Keep original CAD objects independent/editable, but suspend V8 GPU
        // cell rebuilds while importing. The renderer will build its spatial
        // batches once after all entities have been added. This avoids an
        // expensive sequence of intermediate GPU rebuilds on large PDFs.
        const gpuRenderer = global.SafarEdgePdfGpuRenderer;
        const canBatchGpu = !!(gpuRenderer &&
            typeof gpuRenderer.beginImport === 'function' &&
            typeof gpuRenderer.endImport === 'function');
        if (canBatchGpu) gpuRenderer.beginImport();
        try {
            // A larger per-frame batch reduces total import time while yielding
            // to the browser between batches so progress/UI remain responsive.
            const batchSize = 120;
            for (let offset = 0; offset < entities.length; offset += batchSize) {
                const batchEnd = Math.min(offset + batchSize, entities.length);
                for (let i = offset; i < batchEnd; i++) {
                    const item = entities[i];
                    if (
                        ['line', 'polyline', 'circle', 'arc', 'multiline'].includes(item.kind) &&
                        (
                            (Array.isArray(item.points) && item.points.length >= 2) ||
                            (
                                item.kind === 'multiline' &&
                                Array.isArray(item.segments) &&
                                item.segments.length >= 2
                            ) ||
                            (
                                (item.kind === 'circle' || item.kind === 'arc') &&
                                item.center &&
                                Number(item.radius) > 0
                            )
                        )
                    ) {
                        const object = makePdfPathEntity(item, targetLayer, data.sourceKey);

                        if (object) {
                            context.addEntity(object);
                            pathCount++;
                        }

                    } else if (item.kind === 'text' && item.text) {

                        const existingSprite = existingTextMatches && existingTextMatches.get(item);

                        if (makePdfText(item, context, targetLayer, existingSprite, data.sourceKey)) {
                            textCount++;
                        }
                    }
                    processed++;
                }
                setStatus('Importing PDF to layer "' + targetLayer + '"… ' + processed + ' / ' + entities.length + ' objects');
                if (batchEnd < entities.length) await nextFrame();
            }
        } finally {
            // Always release the renderer's import transaction, including when
            // text creation or entity insertion throws midway through import.
            if (canBatchGpu) gpuRenderer.endImport();
        }
        if (!pathCount && !textCount) throw new Error('No supported vector geometry or text was found on this page.');
        if (typeof global.zoomExtents === 'function') global.zoomExtents();
        if (typeof global.setCommandPrompt === 'function')
            global.setCommandPrompt('PDF IMPORT — ' + pathCount + ' editable paths, ' + textCount + ' text objects.');
        setStatus('PDF imported to layer "' + targetLayer + '": ' + pathCount + ' paths, ' + textCount + ' text objects (page ' + data.page + '/' + data.totalPages + ').');
        if (repairingText && global.SafarEdgeProjectFiles) global.SafarEdgeProjectFiles.markDirty();
        return {
            paths: pathCount,
            texts: textCount,
            repairedExistingText: repairingText,
            reusedExistingPaths: repairingExistingPdf ? pathCount : 0,
            geometryStats: data.geometryStats || null,
            linetypeStats: data.linetypeStats || null,
            layer: targetLayer
        };
    }
    async function beginStreamImport(meta, sourceKey) {
        await loadEmbeddedPdfFonts(meta.fontAssets);
        const context = global.CAD.createContext();
        const existingObjects = context.getObjects ? context.getObjects() : [];
        // Preserve the established text-repair path when this page already exists.
        // A fresh page can be imported incrementally without retaining the entire
        // decoded NDJSON entity array in browser memory.
        const sameSourceExists = existingObjects.some(o => o && o.userData && o.userData.pdfSource &&
            (!o.userData.pdfSourceFileKey || o.userData.pdfSourceFileKey === sourceKey));
        if (sameSourceExists) return null;
        const gpuRenderer = global.SafarEdgePdfGpuRenderer;
        const canBatchGpu = !!(gpuRenderer && typeof gpuRenderer.beginImport === 'function' &&
            typeof gpuRenderer.endImport === 'function');
        if (canBatchGpu) gpuRenderer.beginImport();
        return {
            context, meta, sourceKey, targetLayer: getCurrentImportLayer(), gpuRenderer, canBatchGpu,
            pathCount: 0, textCount: 0, processed: 0, addedObjects: [], finished: false
        };
    }
    async function consumeStreamImportBatch(session, entities) {
        const batchSize = 120;
        for (let offset = 0; offset < entities.length; offset += batchSize) {
            const end = Math.min(offset + batchSize, entities.length);
            for (let i = offset; i < end; i++) {
                const item = entities[i];
                if (
                    ['line', 'polyline', 'circle', 'arc', 'multiline'].includes(item.kind) &&
                    (
                        (Array.isArray(item.points) && item.points.length >= 2) ||
                        (
                            item.kind === 'multiline' &&
                            Array.isArray(item.segments) &&
                            item.segments.length >= 2
                        ) ||
                        (
                            (item.kind === 'circle' || item.kind === 'arc') &&
                            item.center &&
                            Number(item.radius) > 0
                        )
                    )
                ) {
                    const object = makePdfPathEntity(item, session.targetLayer, session.sourceKey);

                    if (object) {
                        session.context.addEntity(object);
                        session.addedObjects.push(object);
                        session.pathCount++;
                    }

                } else if (item.kind === 'text' && item.text) {

                    const object = makePdfText(
                        item,
                        session.context,
                        session.targetLayer,
                        null,
                        session.sourceKey
                    );

                    if (object) {
                        session.addedObjects.push(object);
                        session.textCount++;
                    }
                }
                session.processed++;
            }
            setStatus('Importing large PDF page to layer "' + session.targetLayer + '"… ' +
                session.processed.toLocaleString() + ' objects');
            if (end < entities.length) await nextFrame();
        }
    }
    function finishStreamImport(session, expectedCount) {
        if (!session || session.finished) return null;
        session.finished = true;
        if (session.canBatchGpu) session.gpuRenderer.endImport();
        if (!session.pathCount && !session.textCount)
            throw new Error('No supported vector geometry or selectable text was found on this PDF page.');
        if (typeof global.zoomExtents === 'function') global.zoomExtents();
        if (typeof global.setCommandPrompt === 'function')
            global.setCommandPrompt('PDF IMPORT — ' + session.pathCount + ' editable paths, ' + session.textCount + ' text objects.');
        setStatus('PDF imported to layer "' + session.targetLayer + '": ' +
            session.pathCount.toLocaleString() + ' paths, ' + session.textCount.toLocaleString() +
            ' text objects (page ' + session.meta.page + '/' + session.meta.totalPages + ').');
        return {
            paths: session.pathCount, texts: session.textCount,
            repairedExistingText: false, reusedExistingPaths: 0,
            geometryStats: session.meta.geometryStats || null,
            linetypeStats: session.meta.linetypeStats || null,
            layer: session.targetLayer, streamedEntities: expectedCount,
            importMode: 'progressive-client-stream'
        };
    }
    function abortStreamImport(session) {
        if (!session || session.finished) return;
        try {
            for (let i = session.addedObjects.length - 1; i >= 0; i--)
                session.context.removeEntity(session.addedObjects[i]);
        } catch (error) { console.warn('PDF import rollback was partial:', error); }
        if (session.canBatchGpu) session.gpuRenderer.endImport();
        session.finished = true;
    }

    async function importPdf(file) {
        if (!file) return;
        const tools = document.querySelector('.cad-file-tools');
        const endpoint = tools && tools.dataset.pdfImportUrl;
        if (!endpoint) { setStatus('PDF import endpoint is not configured.', true); return; }
        const pageInput = global.prompt('PDF page number to import:', '1');
        if (pageInput === null) return;
        const page = Number.parseInt(pageInput, 10);
        if (!Number.isInteger(page) || page < 1) { setStatus('Enter a valid PDF page number.', true); return; }
        const scaleInput = global.prompt('Import scale multiplier (1 PDF point = 1 CAD unit). For millimetres use 0.3527778:', '1');
        if (scaleInput === null) return;
        const scale = Number(scaleInput);
        if (!Number.isFinite(scale) || scale <= 0) { setStatus('Enter a positive numeric scale.', true); return; }
        lastImportStats = { ready: true, version: PDF_IMPORT_VERSION, status: 'active', stage: 'uploading', receivedEntities: 0, importedAt: new Date().toISOString(), displayMode: 'dark-background-adaptive', sourceColorPreserved: true };
        setStatus('Uploading PDF and preparing progressive extraction: ' + file.name + '…');
        const body = new FormData(); body.append('file', file); body.append('page', String(page)); body.append('scale', String(scale));
        const sourceKey = [file.name, file.size, file.lastModified || 0, page].join('|');
        let activeStreamSession = null;
        try {
            const csrfToken = getCookie('csrftoken');
            if (!csrfToken) {
                throw new Error('Security token is missing. Reload the CAD workspace, then try importing the PDF again.');
            }
            const response = await fetch(endpoint, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'X-CSRFToken': csrfToken },
                body
            });
            if (!response.ok) {
                const responseText = await response.text();
                let errorData = {};
                try { errorData = JSON.parse(responseText); } catch (_) {}
                const serverMessage = errorData.error || errorData.detail || '';
                const safeText = responseText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
                const hint = response.status === 403
                    ? ' Check the Network response: Django CSRF rejection or Vercel Deployment Protection can both return 403.'
                    : '';
                throw new Error((serverMessage || ('PDF import failed (HTTP ' + response.status + ').' + (safeText ? ' ' + safeText : ''))) + hint);
            }
            if (!response.body || !response.body.getReader) throw new Error('This browser does not support streamed PDF import responses.');
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '', data = null, received = 0, completed = false;
            const fallbackEntities = [];
            let streamSession = null;
            while (true) {
                const part = await reader.read();
                if (part.done) break;
                buffer += decoder.decode(part.value, { stream: true });
                let newline;
                while ((newline = buffer.indexOf('\n')) >= 0) {
                    const line = buffer.slice(0, newline).trim();
                    buffer = buffer.slice(newline + 1);
                    if (!line) continue;
                    const record = JSON.parse(line);
                    if (record.type === 'progress') {
                        const stage = String(record.stage || 'processing');
                        lastImportStats = Object.assign({}, lastImportStats, {
                            status: 'active', stage, receivedEntities: received,
                            serverProcessed: Number(record.processed || 0),
                            serverTotal: Number(record.total || 0)
                        });
                        if (stage === 'streaming' && record.total) {
                            setStatus('Receiving PDF batches… ' + Number(record.processed || 0).toLocaleString() + ' / ' + Number(record.total).toLocaleString());
                        } else {
                            setStatus(record.message || 'Preparing PDF import…');
                        }
                    } else if (record.type === 'meta') {
                        data = record.data;
                        streamSession = await beginStreamImport(data, sourceKey);
                        activeStreamSession = streamSession;
                    } else if (record.type === 'entities') {
                        received += record.data.length;
                        lastImportStats = Object.assign({}, lastImportStats, { status: 'active', stage: 'importing', receivedEntities: received });
                        if (streamSession) await consumeStreamImportBatch(streamSession, record.data);
                        else fallbackEntities.push(...record.data);
                        if (!streamSession) setStatus('Receiving PDF geometry… ' + received.toLocaleString() + ' objects');
                    } else if (record.type === 'complete') {
                        completed = true;
                        if (record.count !== received) throw new Error('PDF stream ended with an entity-count mismatch.');
                    } else if (record.type === 'error') throw new Error(record.error || 'PDF extraction failed.');
                }
            }
            buffer += decoder.decode();
            if (buffer.trim()) throw new Error('PDF stream ended with an incomplete data record.');
            if (!data || !completed) throw new Error('PDF import stream was incomplete. Please retry.');
            const result = streamSession
                ? finishStreamImport(streamSession, received)
                : await renderPdfEntities(Object.assign({}, data, { entities: fallbackEntities, sourceKey }));
            activeStreamSession = null;
            lastImportStats = Object.assign({
                ready: true, version: PDF_IMPORT_VERSION, status: 'complete',
                displayMode: 'dark-background-adaptive', sourceColorPreserved: true,
                receivedEntities: received, importedAt: new Date().toISOString()
            }, result || {});
            console.info('SAFAR EDGE PDF import:', result, {
                receivedEntities: received,
                transfer: 'NDJSON chunks',
                clientMode: streamSession ? 'progressive-client-stream' : 'existing-page-repair-buffered'
            });
            if (global.SAFARESTCadFeedback) {
                const stats = lastImportStats || {};
                global.SAFARESTCadFeedback.record('pdf_import', {
                    entity_count: Number(stats.paths || 0) + Number(stats.texts || 0),
                    metadata: {
                        import_version: String(stats.version || PDF_IMPORT_VERSION),
                        status: String(stats.status || 'complete'),
                        paths: Number(stats.paths || 0),
                        texts: Number(stats.texts || 0),
                        received_entities: Number(stats.receivedEntities || 0),
                        recognition: stats.geometryStats && stats.geometryStats.recognition
                            ? stats.geometryStats.recognition : {}
                    }
                });
            }
        } catch (error) {
            abortStreamImport(activeStreamSession);
            lastImportStats = {
                ready: true, version: PDF_IMPORT_VERSION, status: 'error',
                displayMode: 'dark-background-adaptive', sourceColorPreserved: true,
                error: String(error && error.message || error)
            };
            console.error('SAFAR EDGE PDF import error:', error);
            setStatus(error.message || 'Unable to import PDF.', true);
            global.alert(error.message || 'Unable to import PDF.');
        }
    }
    global.SafarEdgePdfImport = {
        version: PDF_IMPORT_VERSION,
        importPdf, render: renderPdfEntities, editText, redrawText: redrawImportedText,
        getStats: () => Object.assign({}, lastImportStats)
    };
    document.addEventListener('DOMContentLoaded', function () {
        const input = document.getElementById('cad-pdf-input');
        if (!input) return;
        input.addEventListener('change', function (event) {
            const file = event.target.files && event.target.files[0];
            importPdf(file); event.target.value = '';
        });
    });
})(window);
