/**
 * SAFAR EDGE CAD — DIMENSION ENGINE
 * Editable dimension entities, units, styles, layers and visual properties.
 */
(function (global) {
    'use strict';
    const CAD = global.CAD;
    const THREE = global.THREE;
    if (!CAD || !THREE) throw new Error('Dimension engine requires CAD and THREE.');

    const STORAGE_KEY = 'safaredge.cad.dimensionSettings.v1';
    const defaults = {
        currentStyle: 'ISO-25',
        currentLayer: '0',
        grid: { bubbleRadius: 25, bubbleOffset: 32, labelTextSize: 28 },
        units: { lengthType: 'Decimal', lengthPrecision: 0, angleType: 'Decimal Degrees', anglePrecision: 0, insertionScale: 'Millimeters', clockwise: false },
        styles: {
            'ISO-25': {
                name: 'ISO-25', linearFormat: 'Decimal', displayUnit: 'mm',
                precision: 0, angularFormat: 'Decimal Degrees', angularPrecision: 0,
                scale: 1, dimensionScale: 1, prefix: '', suffix: '', textHeight: 15, arrowSize: 3,
                textGap: 0.8, extensionOffset: 1.25, extensionOvershoot: 1.25,
                dimensionColor: 'ByLayer', extensionColor: 'ByLayer', textColor: 'ByLayer',
                layer: 'DIMENSION', lineweight: 0.18, linetype: 'Continuous',
                textStyle: 'Standard', textFont: 'Arial', textPlacement: 'Above',
                textOrientation: 'Along dimension line',
                arrowType: 'Closed filled'
            },
            'CIVIL-2.5': {
                name: 'CIVIL-2.5', linearFormat: 'Decimal', displayUnit: 'mm',
                precision: 0, angularFormat: 'Decimal Degrees', angularPrecision: 0,
                scale: 1, dimensionScale: 1, prefix: '', suffix: ' mm', textHeight: 15, arrowSize: 3,
                textGap: 0.8, extensionOffset: 1.25, extensionOvershoot: 1.25,
                dimensionColor: 'ByLayer', extensionColor: 'ByLayer', textColor: 'ByLayer',
                layer: 'DIMENSION', lineweight: 0.18, linetype: 'Continuous',
                textStyle: 'Standard', textFont: 'Arial', textPlacement: 'Above',
                textOrientation: 'Along dimension line',
                arrowType: 'Closed filled'
            }
        },
        layers: {
            '0': { name: '0', color: '#ffffff', lineweight: 0.25, linetype: 'Continuous', linetypeFactor: 1, visible: true, frozen: false, locked: false, plot: true },
            'DIMENSION': { name: 'DIMENSION', color: '#ffff00', lineweight: 0.18, linetype: 'Continuous', linetypeFactor: 1, visible: true, frozen: false, locked: false, plot: true },
            'Grid': { name: 'Grid', color: '#35c6d4', lineweight: 0.25, linetype: 'Dashed', linetypeFactor: 1, visible: true, frozen: false, locked: false, plot: true }
        }
    };

    function clone(value) { return JSON.parse(JSON.stringify(value)); }
    function loadSettings() {
        try {
            const saved = JSON.parse(global.localStorage.getItem(STORAGE_KEY) || 'null');
            if (!saved || typeof saved !== 'object') return clone(defaults);
            return {
                currentStyle: saved.currentStyle || defaults.currentStyle,
                styles: Object.assign(clone(defaults.styles), saved.styles || {}),
                layers: Object.assign(clone(defaults.layers), saved.layers || {}),
                currentLayer: saved.currentLayer || defaults.currentLayer,
                grid: Object.assign(clone(defaults.grid), saved.grid || {}),
                units: Object.assign(clone(defaults.units), saved.units || {})
            };
        } catch (_) { return clone(defaults); }
    }
    let settings = loadSettings();
    Object.values(settings.layers || {}).forEach(layer => {
        if (layer && !(Number(layer.linetypeFactor) > 0)) layer.linetypeFactor = 1;
    });
    Object.values(settings.styles || {}).forEach(style => {
        if (style && !style.textOrientation) style.textOrientation = 'Along dimension line';
    });

    // One-time correction for the Grid layer's previously applied scale of 100.
    // Keep this as a migration (rather than a permanent override) so the user
    // can freely change the Grid linetype scale later in Layer Properties.
    (function migrateGridLinetypeScaleToStandard() {
        const migrationKey = STORAGE_KEY + '.gridLinetypeScale100To1';
        try {
            if (global.localStorage.getItem(migrationKey) === '1') return;
            const gridLayer = settings.layers && settings.layers.Grid;
            if (gridLayer && Number(gridLayer.linetypeFactor) === 100) {
                gridLayer.linetypeFactor = 1;
            }
            global.localStorage.setItem(migrationKey, '1');
        } catch (_) {
            // The regular settings save below will persist the correction
            // when localStorage is available.
            const gridLayer = settings.layers && settings.layers.Grid;
            if (gridLayer && Number(gridLayer.linetypeFactor) === 100) {
                gridLayer.linetypeFactor = 1;
            }
        }
    })();

    // One-time migration: change default Layer 0 lineweight
    // from 0.00 mm to 0.25 mm.
    // Existing lineweight options remain unchanged.
    (function migrateDefaultLayerLineweightTo025() {
        const migrationKey = STORAGE_KEY + '.defaultLayer0LineweightTo025';

        try {
            if (global.localStorage.getItem(migrationKey) === '1') return;

            const defaultLayer = settings.layers && settings.layers['0'];
            let changed = false;

            if (defaultLayer && Number(defaultLayer.lineweight) === 0) {
                defaultLayer.lineweight = 0.25;
                changed = true;
            }

            global.localStorage.setItem(migrationKey, '1');

            if (changed) {
                save();
                markProjectDirty();
            }
        } catch (_) {
            const defaultLayer = settings.layers && settings.layers['0'];

            if (defaultLayer && Number(defaultLayer.lineweight) === 0) {
                defaultLayer.lineweight = 0.25;
            }
        }
    })();

    // SAFAR EDGE: migrate legacy default dimension sizes.
    (function migrateDefaultDimensionSizes() {
        let changed = false;

        ['ISO-25', 'CIVIL-2.5'].forEach(name => {
            const style = settings.styles[name];
            if (!style) return;

            if (Number(style.arrowSize) === 2.5) {
                style.arrowSize = 100;
                changed = true;
            }

            if (Number(style.textHeight) === 2.5) {
                style.textHeight = 200;
                changed = true;
            }
        });

        if (changed) save();
    })();

    function save() {
        try { global.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); }
        catch (_) { /* storage may be unavailable in private browsing */ }
    }
    function markProjectDirty() {
        const projectFiles = global.SafarEdgeProjectFiles;
        if (projectFiles && typeof projectFiles.markDirty === 'function') {
            projectFiles.markDirty();
        }
    }
    function currentStyle() {
        return clone(settings.styles[settings.currentStyle] || settings.styles['ISO-25'] || defaults.styles['ISO-25']);
    }
    function getLayer(name) {
        return settings.layers[name] || settings.layers['0'] || defaults.layers['0'];
    }
    function resolveColor(value, layerName) {
        if (!value || value === 'ByLayer') return getLayer(layerName).color;
        if (value === 'ByBlock') return '#ffffff';
        return value;
    }
    const unitFactors = { mm: 1, cm: 10, m: 1000, inch: 25.4, ft: 304.8 };
    function number(value, precision) {
        return Number(value).toFixed(Math.max(0, Math.min(8, Number(precision) || 0)));
    }
    function formatArchitectural(mm, fractional) {
        const totalInches = mm / 25.4;
        const feet = Math.floor(Math.abs(totalInches) / 12);
        const inches = Math.abs(totalInches) - feet * 12;
        const denominator = fractional ? 16 : 1;
        const whole = Math.floor(inches);
        let numerator = Math.round((inches - whole) * denominator);
        let inchWhole = whole;
        if (numerator >= denominator) { inchWhole += 1; numerator = 0; }
        let frac = '';
        if (numerator) {
            let a = numerator, b = denominator;
            while (b) { const t = b; b = a % b; a = t; }
            numerator /= a; const den = denominator / a;
            frac = ` ${numerator}/${den}`;
        }
        const sign = mm < 0 ? '-' : '';
        return `${sign}${feet}'-${inchWhole}${frac}"`;
    }
    function formatLinear(value, style) {
        const scaled = value * (Number(style.scale) || 1);
        const unit = style.displayUnit || 'mm';
        const factor = unitFactors[unit] || 1;
        const display = scaled / factor;
        let result;
        switch (style.linearFormat) {
            case 'Architectural': result = formatArchitectural(scaled, true); break;
            case 'Engineering': result = formatArchitectural(scaled, false); break;
            case 'Fractional': {
                const denom = 16, whole = Math.floor(Math.abs(display));
                let n = Math.round((Math.abs(display) - whole) * denom);
                let a = n, b = denom; while (b) { const t=b; b=a%b; a=t; }
                const fraction = n ? ` ${n/a}/${denom/a}` : '';
                result = `${display < 0 ? '-' : ''}${whole}${fraction}`;
                break;
            }
            case 'Scientific': result = display.toExponential(Math.min(8, Number(style.precision) || 0)); break;
            default: result = number(display, style.precision);
        }
        return `${style.prefix || ''}${result}${style.suffix || (style.linearFormat === 'Decimal' && style.showUnitSuffix ? ` ${unit}` : '')}`;
    }
    function formatAngle(radians, style) {
        const clockwise = !!(settings.units && settings.units.clockwise);
        const displayRadians = clockwise ? ((Math.PI * 2 - radians) % (Math.PI * 2)) : radians;
        let degrees = displayRadians * 180 / Math.PI;
        const precision = Math.max(0, Math.min(6, Number(style.angularPrecision) || 0));
        switch (style.angularFormat) {
            case 'Radians': return `${number(displayRadians, precision)} rad`;
            case 'Gradians': return `${number(degrees * 10 / 9, precision)}g`;
            case 'Degrees Minutes Seconds': {
                const abs = Math.abs(degrees), d = Math.floor(abs), minsFloat = (abs-d)*60;
                const m = Math.floor(minsFloat), sec = (minsFloat-m)*60;
                return `${degrees < 0 ? '-' : ''}${d}°${m}'${number(sec, precision)}"`;
            }
            default: return `${number(degrees, precision)}°`;
        }
    }
    function vec(p) {
        if (p && p.isVector3) return p.clone();
        if (Array.isArray(p)) return new THREE.Vector3(Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0);
        if (p && typeof p === 'object') return new THREE.Vector3(Number(p.x) || 0, Number(p.y) || 0, Number(p.z) || 0);
        throw new TypeError('Invalid dimension point. Expected Vector3, [x,y,z], or {x,y,z}.');
    }
    // Plane-aware dimension coordinates. All dimension construction is performed
    // in a local 2D basis, then mapped back to world space for Three.js rendering.
    function getDimensionFrame(name, originOverride) {
        let active = null;
        try {
            const api = global.SafarEdge3D;
            if (api && typeof api.getDrawingFrame === 'function') active = api.getDrawingFrame();
        } catch (_) {}
        const planeName = String(name || (active && active.name) || 'XY').toUpperCase();
        if (active && active.name === planeName && active.origin && active.u && active.v) {
            return {
                name: planeName,
                origin: originOverride ? vec(originOverride) : vec(active.origin),
                u: vec(active.u).normalize(),
                v: vec(active.v).normalize()
            };
        }
        const axes = {
            XY: [ [1,0,0], [0,1,0], [0,0,1] ],
            XZ: [ [1,0,0], [0,0,1], [0,-1,0] ],
            YZ: [ [0,1,0], [0,0,1], [1,0,0] ]
        }[planeName] || [ [1,0,0], [0,1,0], [0,0,1] ];
        return {
            name: planeName,
            origin: originOverride ? vec(originOverride) : new THREE.Vector3(),
            u: new THREE.Vector3().fromArray(axes[0]),
            v: new THREE.Vector3().fromArray(axes[1])
        };
    }
    function toDimensionPlane(point, frame) {
        const offset = vec(point).sub(frame.origin);
        return new THREE.Vector3(offset.dot(frame.u), offset.dot(frame.v), 0);
    }
    function fromDimensionPlane(point, frame) {
        return frame.origin.clone()
            .addScaledVector(frame.u, point.x)
            .addScaledVector(frame.v, point.y);
    }
    function mapDimensionGeometryToWorld(segments, textPoint, arrowFaces, frame) {
        segments.forEach(segment => {
            segment[0] = fromDimensionPlane(segment[0], frame);
            segment[1] = fromDimensionPlane(segment[1], frame);
        });
        if (textPoint) textPoint.copy(fromDimensionPlane(textPoint, frame));
        if (arrowFaces) arrowFaces.forEach(face => {
            for (let i = 0; i < face.length; i++) face[i] = fromDimensionPlane(face[i], frame);
        });
    }
    // All dimension segments use the same [start, end] pair structure.
    // The previous flattened-vector structure broke DIMANGULAR rendering.
    function addSegment(out, a, b) { out.push([vec(a), vec(b)]); }

    function arrowSegments(out, tip, direction, size, type, arrowFaces) {
        const d = vec(direction).normalize();
        const n = new THREE.Vector3(-d.y, d.x, 0);

        const back = vec(tip).addScaledVector(d, size * 1.35);
        const half = size * 0.18;

        const left = back.clone().addScaledVector(n, half);
        const right = back.clone().addScaledVector(n, -half);

        if (type === 'Open') {
            addSegment(out, left, tip);
            addSegment(out, tip, right);

        } else if (type === 'Architectural tick') {
            addSegment(
                out,
                tip.clone().addScaledVector(n, half),
                tip.clone().addScaledVector(n, -half)
            );

        } else if (type === 'Dot') {
            const r = size * 0.22;

            for (let i = 0; i < 12; i++) {
                const a = i * Math.PI / 6;
                const b = (i + 1) * Math.PI / 6;

                addSegment(
                    out,
                    new THREE.Vector3(
                        tip.x + Math.cos(a) * r,
                        tip.y + Math.sin(a) * r,
                        tip.z
                    ),
                    new THREE.Vector3(
                        tip.x + Math.cos(b) * r,
                        tip.y + Math.sin(b) * r,
                        tip.z
                    )
                );
            }

        } else {
            // Closed filled arrow: retain the outline and add a solid face.
            addSegment(out, tip, left);
            addSegment(out, left, right);
            addSegment(out, right, tip);

            if (arrowFaces) {
                arrowFaces.push([
                    tip.clone(),
                    left.clone(),
                    right.clone()
                ]);
            }
        }
    }

    // Model-space display multiplier. Text and arrows are deliberately
    // converted independently: changing textHeight never changes arrowSize.
    // Both remain model-space geometry, so normal CAD zoom affects both.
    const DIMENSION_TEXT_DISPLAY_FACTOR = 10;
    const DIMENSION_ARROW_DISPLAY_FACTOR = 10;
    function visualTextHeight(style) {
        return Math.max(0.1, Number(style && style.textHeight) || 20) * DIMENSION_TEXT_DISPLAY_FACTOR;
    }
    function visualArrowSize(style) {
        return Math.max(0.1, Number(style && style.arrowSize) || 10) * DIMENSION_ARROW_DISPLAY_FACTOR;
    }

    function makeTextSprite(text, position, style, color) {
        const canvas = document.createElement('canvas');
        const fontPx = 64;
        const font = `${fontPx}px ${style.textFont || 'Arial'}`;
        const ctx = canvas.getContext('2d');
        ctx.font = font;
        const metrics = ctx.measureText(text || ' ');
        canvas.width = Math.max(128, Math.ceil(metrics.width + 32));
        canvas.height = 96;
        const c = canvas.getContext('2d');
        c.font = font; c.textBaseline = 'middle'; c.textAlign = 'center';
        c.fillStyle = color; c.fillText(text, canvas.width/2, canvas.height/2);
        const texture = new THREE.CanvasTexture(canvas);
        texture.needsUpdate = true;
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
            map: texture, transparent: true, depthTest: false, depthWrite: false
        }));
        // Sprite size is driven by the independently converted text height.
        // It remains in model space and therefore zooms with CAD geometry.
        const h = Math.max(0.1,
            (Number(style.textHeight) || 20) * (Number(style.dimensionScale) || 1)
        );
        const baseWidth = Math.max(h*1.2, h * (text.length || 1) * 0.62);
        const baseHeight = h*1.35;
        sprite.scale.set(baseWidth, baseHeight, 1);
        sprite.userData.dimensionTextBaseScale = { x: baseWidth, y: baseHeight };
        // Keep the sprite in drawing/model units. Do not impose a minimum
        // screen-pixel size: the orthographic camera must scale text together
        // with the drawing during zoom in/out. Object3D.clone() then preserves
        // the complete text geometry/material/scale without a render callback.
        sprite.position.copy(position);
        sprite.renderOrder = 9000;
        sprite.frustumCulled = false;
        sprite.userData.isDimensionText = true;
        return sprite;
    }
    function getDimensionTextRotation(style, meta) {
        const orientation = String(
            style && style.textOrientation || 'Along dimension line'
        );

        let rotation = Number.isFinite(meta && meta.textRotation)
            ? meta.textRotation
            : 0;

        if (orientation === 'Horizontal') {
            rotation = 0;
        } else if (orientation === 'Vertical') {
            rotation = Math.PI / 2;
        } else if (orientation === 'Perpendicular to dimension line') {
            rotation += Math.PI / 2;
        }
        // Along dimension line and Inclined:
        // retain the actual dimension-line angle.

        // Keep text readable and avoid upside-down text.
        while (rotation > Math.PI / 2 + 1e-9) {
            rotation -= Math.PI;
        }

        while (rotation <= -Math.PI / 2 + 1e-9) {
            rotation += Math.PI;
        }

        return rotation;
    }
    function getScreenTextRotation(style, meta, frame) {
        const planeRotation = getDimensionTextRotation(style, meta);
        const localDirection = new THREE.Vector3(Math.cos(planeRotation), Math.sin(planeRotation), 0);
        const worldDirection = frame.u.clone().multiplyScalar(localDirection.x)
            .addScaledVector(frame.v, localDirection.y);
        let cam = null;
        try { if (typeof camera !== 'undefined' && camera && camera.quaternion) cam = camera; } catch (_) {}
        if (!cam && global.camera && global.camera.quaternion) cam = global.camera;
        if (!cam) return planeRotation;
        const screenDirection = worldDirection.applyQuaternion(cam.quaternion.clone().invert());
        let rotation = Math.atan2(screenDirection.y, screenDirection.x);
        while (rotation > Math.PI / 2 + 1e-9) rotation -= Math.PI;
        while (rotation <= -Math.PI / 2 + 1e-9) rotation += Math.PI;
        return rotation;
    }

    function makeEntity(segments, text, textPoint, meta, styleOverride, arrowFaces) {
        const authoredStyle = Object.assign(currentStyle(), styleOverride || {});
        if (!authoredStyle.textOrientation) authoredStyle.textOrientation = 'Along dimension line';
        // Preserve authored values in styleSnapshot, but construct visible
        // glyphs using the internal display reference. Preserve authored values
        // in styleSnapshot while scaling text and arrows consistently.
        const style = Object.assign({}, authoredStyle, {
            // Independent conversions preserve the user's two separate
            // controls while making ordinary values (20 / 10) readable.
            textHeight: visualTextHeight(authoredStyle),
            arrowSize: visualArrowSize(authoredStyle)
        });
        const layer = style.layer || 'DIMENSION';
        const dimColor = resolveColor(style.dimensionColor, layer);
        const extColor = resolveColor(style.extensionColor, layer);
        const textColor = resolveColor(style.textColor, layer);
        const extensionCount = Math.max(0, Math.min(segments.length, Number(meta.extensionCount)||0));
        const lineweight = style.lineweight === 'ByLayer' ? getLayer(layer).lineweight : (Number(style.lineweight)||1);
        const lineType = style.linetype === 'ByLayer' ? getLayer(layer).linetype : style.linetype;
        const materialFor = color => lineType && lineType !== 'Continuous'
            ? new THREE.LineDashedMaterial({ color: color, linewidth: lineweight,
                dashSize: lineType === 'Center' ? 4 : 3, gapSize: lineType === 'Dotted' ? 2 : 1.5 })
            : new THREE.LineBasicMaterial({ color: color, linewidth: lineweight });
        // Create the text sprite before building the dimension line so the
        // line can be interrupted precisely beneath the text. The gap is
        // measured along each segment using the rotated text bounding box.
        const sprite = makeTextSprite(text, vec(textPoint), style, textColor);
        const dimensionFrame = getDimensionFrame(meta && meta.workPlane, meta && meta.workPlaneOrigin);
        const planeTextRotation = getDimensionTextRotation(style, meta);
        // Sprite text faces the camera, so its rotation must be calculated in
        // camera/screen coordinates, not raw world X/Y.
        sprite.material.rotation = getScreenTextRotation(style, meta, dimensionFrame);
        const textCenter = vec(textPoint);
        const textCenter2 = toDimensionPlane(textCenter, dimensionFrame);
        const hasVisibleText = String(text || '').length > 0;
        const textRotation = planeTextRotation || 0;
        const halfWidth = sprite.scale.x * 0.5;
        const halfHeight = sprite.scale.y * 0.5;
        const textPadding = Math.max(0.5, (Number(style.textGap) || 0.8) * (Number(style.dimensionScale) || 1));

        const mainSegments = [];
        segments.slice(extensionCount).forEach(segment => {
            // Do all text-gap and angle calculations in the active plane.
            // World X/Y calculations are incorrect for Front (XZ) and Side (YZ).
            const a = vec(segment[0]);
            const b = vec(segment[1]);
            const a2 = toDimensionPlane(a, dimensionFrame);
            const b2 = toDimensionPlane(b, dimensionFrame);
            const delta2 = b2.clone().sub(a2);
            const length2 = delta2.length();
            if (length2 < 1e-9) return;
            const direction2 = delta2.clone().normalize();
            const fromA2 = textCenter2.clone().sub(a2);
            const along = fromA2.dot(direction2);
            const closest2 = a2.clone().addScaledVector(direction2, Math.max(0, Math.min(length2, along)));
            const perpendicularDistance = closest2.distanceTo(textCenter2);
            const segmentAngle = Math.atan2(direction2.y, direction2.x);
            const angleToText = segmentAngle - textRotation;
            const projectedHalf = Math.abs(Math.cos(angleToText)) * halfWidth +
                Math.abs(Math.sin(angleToText)) * halfHeight + textPadding;
            const projectedPerpendicularHalf =
                Math.abs(Math.sin(angleToText)) * halfWidth +
                Math.abs(Math.cos(angleToText)) * halfHeight + textPadding;
            const gapStart = along - projectedHalf;
            const gapEnd = along + projectedHalf;
            const intersectsText = hasVisibleText &&
                perpendicularDistance <= Math.max(0.75, projectedPerpendicularHalf) &&
                projectedHalf > 0 &&
                gapEnd > 0 && gapStart < length2;
            if (!intersectsText) {
                mainSegments.push([a, b]);
                return;
            }
            const keptStart = Math.max(0, gapStart);
            const keptEnd = Math.min(length2, gapEnd);
            // Interpolate on the original world-space segment using local-plane
            // distances, retaining the exact X/Y/Z orientation of the entity.
            if (keptStart > 0.01) {
                mainSegments.push([a, a.clone().lerp(b, keptStart / length2)]);
            }
            if (keptEnd < length2 - 0.01) {
                mainSegments.push([a.clone().lerp(b, keptEnd / length2), b]);
            }
        });
        const vertices = [];
        mainSegments.forEach(s => vertices.push(vec(s[0]), vec(s[1])));
        const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
        const material = materialFor(dimColor);
        const entity = new THREE.LineSegments(geometry, material);
        if (lineType !== 'Continuous' && entity.computeLineDistances) entity.computeLineDistances();
        if (extensionCount) {
            const extVertices = [];
            segments.slice(0, extensionCount).forEach(s => extVertices.push(vec(s[0]), vec(s[1])));
            const extGeometry = new THREE.BufferGeometry().setFromPoints(extVertices);
            const extMaterial = materialFor(extColor);
            const extEntity = new THREE.LineSegments(extGeometry, extMaterial);
            if (lineType !== 'Continuous' && extEntity.computeLineDistances) extEntity.computeLineDistances();
            extEntity.userData.isDimensionExtension = true;
            entity.add(extEntity);
        }
        entity.userData = {
            type: 'dimension', dimensionType: meta.type, dimensionData: clone(meta),
            // Keep the authoring plane at the entity root for fast visibility
            // filtering; dimensionData remains the authoritative saved record.
            workPlane: String(meta && meta.workPlane || 'XY').toUpperCase(),
            // ISO dimensions are temporary inspection annotations. They are
            // removed when leaving ISO and excluded from project persistence.
            isIsoTemporaryDimension: String(meta && meta.workPlane || 'XY').toUpperCase() === 'ISO',
            dimensionText: text, textOverride: style.textOverride || '', styleName: settings.currentStyle,
            styleSnapshot: clone(authoredStyle), layer: layer, originalColor: new THREE.Color(dimColor).getHex(),
            properties: { dimensionColor: style.dimensionColor, extensionColor: style.extensionColor,
                textColor: style.textColor, lineweight: style.lineweight, linetype: style.linetype }
        };
        // Render closed-filled arrowheads independently of the CAD FILL setting.
        if (arrowFaces && arrowFaces.length) {
            const arrowVertices = [];

            arrowFaces.forEach(face => {
                arrowVertices.push(
                    face[0].x, face[0].y, face[0].z,
                    face[1].x, face[1].y, face[1].z,
                    face[2].x, face[2].y, face[2].z
                );
            });

            const arrowGeometry = new THREE.BufferGeometry();

            arrowGeometry.setAttribute(
                'position',
                new THREE.Float32BufferAttribute(arrowVertices, 3)
            );

            arrowGeometry.computeVertexNormals();

            const arrowMaterial = new THREE.MeshBasicMaterial({
                color: dimColor,
                side: THREE.DoubleSide,
                depthTest: false,
                depthWrite: false,
                transparent: false
            });

            const filledArrows = new THREE.Mesh(
                arrowGeometry,
                arrowMaterial
            );

            filledArrows.renderOrder = 8999;
            filledArrows.userData.isDimensionArrowFill = true;

            entity.add(filledArrows);
        }

        entity.add(sprite);
        return entity;
    }
    function createLinear(p1, p2, location, aligned, styleOverride) {
        const worldPoints = { p1: vec(p1), p2: vec(p2), location: vec(location) };
        const dimensionFrame = getDimensionFrame(styleOverride && styleOverride.workPlane, styleOverride && styleOverride.workPlaneOrigin);
        p1=toDimensionPlane(worldPoints.p1,dimensionFrame);
        p2=toDimensionPlane(worldPoints.p2,dimensionFrame);
        location=toDimensionPlane(worldPoints.location,dimensionFrame);
        const style=Object.assign(currentStyle(),styleOverride||{});
        const delta=p2.clone().sub(p1);
        const length=delta.length();
        if (length < 1e-9) return null;
        let u, n, q1, q2, measured;
        if (aligned) {
            u=delta.clone().normalize(); n=new THREE.Vector3(-u.y,u.x,0);
            const mid=p1.clone().add(p2).multiplyScalar(0.5);
            const sign=Math.sign(location.clone().sub(mid).dot(n)) || 1;
            const off=Math.abs(location.clone().sub(mid).dot(n));
            n.multiplyScalar(sign);
            q1=p1.clone().addScaledVector(n,off); q2=p2.clone().addScaledVector(n,off);
            measured=length;
        } else if (Math.abs(delta.x) >= Math.abs(delta.y)) {
            const y=location.y; q1=new THREE.Vector3(p1.x,y,p1.z); q2=new THREE.Vector3(p2.x,y,p2.z);
            n=new THREE.Vector3(0,Math.sign(y-(p1.y+p2.y)/2)||1,0);
            u=new THREE.Vector3(Math.sign(delta.x)||1,0,0); measured=Math.abs(delta.x);
        } else {
            const x=location.x; q1=new THREE.Vector3(x,p1.y,p1.z); q2=new THREE.Vector3(x,p2.y,p2.z);
            // Keep the extension-line normal tied to the cursor side. Text
            // placement is handled independently below so it cannot alter
            // extension geometry.
            n=new THREE.Vector3(Math.sign(x-(p1.x+p2.x)/2)||1,0,0);
            u=new THREE.Vector3(0,Math.sign(delta.y)||1,0); measured=Math.abs(delta.y);
        }
        const offVec=q1.clone().sub(p1), off=offVec.length();
        const dimScale=Number(style.dimensionScale)||1;
        const extOff=(Number(style.extensionOffset)||0)*dimScale, over=(Number(style.extensionOvershoot)||0)*dimScale;
        const e1=p1.clone().addScaledVector(n,extOff), e2=q1.clone().addScaledVector(n,over);
        const e3=p2.clone().addScaledVector(n,extOff), e4=q2.clone().addScaledVector(n,over);
        const text=style.textOverride || formatLinear(measured,style);
        const midpoint=q1.clone().add(q2).multiplyScalar(0.5);
        const textHeight = visualTextHeight(style) * dimScale;
        const estimatedTextWidth = Math.max(textHeight * 1.2, textHeight * (text.length || 1) * 0.62);
        const fitMargin = Math.max(0.5, (Number(style.textGap) || 0.8) * dimScale);
        const arrowClearance = visualArrowSize(style) * 1.35 * dimScale;
        // If the text cannot fit between the arrowheads with readable margins,
        // place it just outside the second arrow instead of squeezing it.
        const textFits = estimatedTextWidth + 2 * (fitMargin + arrowClearance) <= length;
        // ---------------------------------------------------------
        // DIMENSION TEXT PLACEMENT
        // On line / Above line / Below line
        // ---------------------------------------------------------

        const textPlacement = String(
            style.textPlacement || 'Above'
        );

        // On-line text needs a gap in the dimension line.
        // Centered is retained for compatibility with older styles.
        const isOnLine =
            textPlacement === 'On line' ||
            textPlacement === 'Centered';

        const gapHalf = isOnLine && textFits
            ? (
                estimatedTextWidth * 0.5 +
                fitMargin
            )
            : 0;

        const leftGap = midpoint.clone().addScaledVector(u, -gapHalf);
        const rightGap = midpoint.clone().addScaledVector(u, gapHalf);

        const segs = [
            [e1, e2],
            [e3, e4],
            [q1, leftGap],
            [rightGap, q2]
        ];

        const arrowFaces = [];
        const as = visualArrowSize(style) * 1.35 * dimScale;

        arrowSegments(segs, q1, u, as, style.arrowType, arrowFaces);
        arrowSegments(segs, q2, u.clone().negate(), as, style.arrowType, arrowFaces);

        const textPoint = midpoint.clone();

        // Above and Below use a perpendicular offset.
        // On line keeps the text centre on the dimension line.
        if (textPlacement === 'Above' || textPlacement === 'Below') {

            const orientationTolerance = 0.01;

            const isHorizontal =
                Math.abs(delta.y) <=
                Math.abs(delta.x) * orientationTolerance;

            const isVertical =
                Math.abs(delta.x) <=
                Math.abs(delta.y) * orientationTolerance;

            let textPlacementNormal;

            if (isHorizontal) {
                textPlacementNormal = new THREE.Vector3(0, 1, 0);

            } else if (isVertical) {
                textPlacementNormal = new THREE.Vector3(-1, 0, 0);

            } else {
                textPlacementNormal = n.clone();

                // Keep the inclined text on a consistent side.
                if (
                    textPlacementNormal.y < -1e-9 ||
                    (
                        Math.abs(textPlacementNormal.y) <= 1e-9 &&
                        textPlacementNormal.x > 0
                    )
                ) {
                    textPlacementNormal.negate();
                }
            }

            // Below is the opposite side of Above.
            if (textPlacement === 'Below') {
                textPlacementNormal.negate();
            }

            const textOffset =
                visualTextHeight(style) * 0.7 * dimScale;

            textPoint.addScaledVector(
                textPlacementNormal,
                textOffset
            );
        }

        // If the text cannot fit between the arrowheads,
        // move it outside the dimension line.
        if (!textFits) {
            textPoint.copy(q2).addScaledVector(
                u,
                arrowClearance +
                fitMargin +
                estimatedTextWidth * 0.5
            );
        }
        mapDimensionGeometryToWorld(segs,textPoint,arrowFaces,dimensionFrame);
        const meta={type:aligned?'aligned':'linear',p1:worldPoints.p1.toArray(),p2:worldPoints.p2.toArray(),location:worldPoints.location.toArray(),aligned:!!aligned,measured:measured,extensionCount:2,textRotation:Math.atan2(u.y,u.x),workPlane:dimensionFrame.name,workPlaneOrigin:dimensionFrame.origin.toArray()};
        return makeEntity(
            segs,
            text,
            textPoint,
            meta,
            style,
            arrowFaces
        );
    }
    function createAngular(vertex, ray1, ray2, arcPoint, styleOverride) {
        const worldPoints = { vertex:vec(vertex), ray1:vec(ray1), ray2:vec(ray2), arcPoint:vec(arcPoint) };
        const dimensionFrame = getDimensionFrame(styleOverride && styleOverride.workPlane, styleOverride && styleOverride.workPlaneOrigin);
        vertex=toDimensionPlane(worldPoints.vertex,dimensionFrame);
        ray1=toDimensionPlane(worldPoints.ray1,dimensionFrame);
        ray2=toDimensionPlane(worldPoints.ray2,dimensionFrame);
        arcPoint=toDimensionPlane(worldPoints.arcPoint,dimensionFrame);
        const style=Object.assign(currentStyle(),styleOverride||{});
        const v1=ray1.clone().sub(vertex).normalize(), v2=ray2.clone().sub(vertex).normalize();
        let a1=Math.atan2(v1.y,v1.x), a2=Math.atan2(v2.y,v2.x);
        let sweep=((a2-a1)%(Math.PI*2)+Math.PI*2)%(Math.PI*2);
        const mid=a1+sweep/2;
        const desired=Math.atan2(arcPoint.y-vertex.y,arcPoint.x-vertex.x);
        const test=((desired-a1)%(Math.PI*2)+Math.PI*2)%(Math.PI*2);
        if (test>sweep) { const t=a1; a1=a2; a2=t; sweep=Math.PI*2-sweep; }
        const radius=Math.max(1e-4,arcPoint.distanceTo(vertex));
        const segments=[];
        const arrowFaces = [];
        const steps=Math.max(12,Math.ceil(sweep*24));
        let prev=new THREE.Vector3(vertex.x+Math.cos(a1)*radius,vertex.y+Math.sin(a1)*radius,vertex.z);
        for(let i=1;i<=steps;i++){
            const a=a1+sweep*i/steps;
            const next=new THREE.Vector3(vertex.x+Math.cos(a)*radius,vertex.y+Math.sin(a)*radius,vertex.z);
            addSegment(segments,prev,next); prev=next;
        }
        const end1=vertex.clone().addScaledVector(v1,radius);
        const end2=vertex.clone().addScaledVector(v2,radius);
        addSegment(segments,vertex,end1); addSegment(segments,vertex,end2);
        const t1=new THREE.Vector3(vertex.x+Math.cos(a1)*radius,vertex.y+Math.sin(a1)*radius,vertex.z);
        const t2=new THREE.Vector3(vertex.x+Math.cos(a1+sweep)*radius,vertex.y+Math.sin(a1+sweep)*radius,vertex.z);
        arrowSegments(segments,t1,new THREE.Vector3(-Math.sin(a1),Math.cos(a1),0),visualArrowSize(style)*(Number(style.dimensionScale)||1),style.arrowType,arrowFaces);
        arrowSegments(segments,t2,new THREE.Vector3(Math.sin(a1+sweep),-Math.cos(a1+sweep),0),visualArrowSize(style)*(Number(style.dimensionScale)||1),style.arrowType,arrowFaces);
        const angle=Math.min(sweep,Math.PI*2-sweep);
        const textPoint=new THREE.Vector3(vertex.x+Math.cos(a1+sweep/2)*(radius+visualTextHeight(style)*(Number(style.dimensionScale)||1)),vertex.y+Math.sin(a1+sweep/2)*(radius+visualTextHeight(style)*(Number(style.dimensionScale)||1)),vertex.z);
        mapDimensionGeometryToWorld(segments,textPoint,arrowFaces,dimensionFrame);
        return makeEntity(segments,style.textOverride || formatAngle(angle,style),textPoint,
            {type:'angular',vertex:worldPoints.vertex.toArray(),ray1:worldPoints.ray1.toArray(),ray2:worldPoints.ray2.toArray(),arcPoint:worldPoints.arcPoint.toArray(),radians:angle,textRotation:a1+sweep/2+Math.PI/2,workPlane:dimensionFrame.name,workPlaneOrigin:dimensionFrame.origin.toArray()},style,arrowFaces);
    }
    function createRadial(center, radius, location, diameter, styleOverride) {
        const worldPoints = { center:vec(center), location:vec(location) };
        const dimensionFrame = getDimensionFrame(styleOverride && styleOverride.workPlane, styleOverride && styleOverride.workPlaneOrigin);
        center=toDimensionPlane(worldPoints.center,dimensionFrame);
        location=toDimensionPlane(worldPoints.location,dimensionFrame);
        radius=Math.abs(Number(radius));
        const style=Object.assign(currentStyle(),styleOverride||{});
        if (!Number.isFinite(radius)||radius<1e-9) return null;
        const dir=location.clone().sub(center);
        if (dir.length()<1e-9) dir.set(1,0,0);
        dir.normalize();
        const edge=center.clone().addScaledVector(dir,radius);
        const opposite=center.clone().addScaledVector(dir,-radius);
        const segs=diameter?[[opposite,edge]]:[[center,edge]];
        const arrowFaces = [];
        if(diameter){
            arrowSegments(segs,edge,dir.clone().negate(),visualArrowSize(style)*(Number(style.dimensionScale)||1),style.arrowType,arrowFaces);
            arrowSegments(segs,opposite,dir,visualArrowSize(style)*(Number(style.dimensionScale)||1),style.arrowType,arrowFaces);
        }else{
            arrowSegments(segs,edge,dir.clone().negate(),visualArrowSize(style)*(Number(style.dimensionScale)||1),style.arrowType,arrowFaces);
        }
        const value=diameter?radius*2:radius;
        const prefix=diameter?'Ø':'R';
        const text=style.textOverride || `${prefix}${formatLinear(value,style)}`;
        // Radial and diameter labels are centred on their dimension line,
        // matching linear dimensions. Move outside the arrow only when there
        // is insufficient room for the complete label and its clear margins.
        const lineStart = diameter ? opposite : center;
        const lineEnd = edge;
        const textPoint = lineStart.clone().add(lineEnd).multiplyScalar(0.5);
        const dimScale = Number(style.dimensionScale) || 1;
        // Resolve text height before using it to calculate the radial label offset.
        const textHeight = visualTextHeight(style) * dimScale;
        // For radial dimensions, Along-dimension text sits just above the
        // radius/diameter line while remaining centred along its length.
        // The positive 2D normal is the readable 'above' side of the line.
        if (style.textOrientation !== 'Perpendicular to dimension line') {
            const normal = new THREE.Vector3(-dir.y, dir.x, 0);
            textPoint.addScaledVector(normal, Math.max(0.5, textHeight * 0.7));
        }
        const estimatedTextWidth = Math.max(textHeight * 1.2, textHeight * (text.length || 1) * 0.62);
        const fitMargin = Math.max(0.5, (Number(style.textGap) || 0.8) * dimScale);
        const arrowClearance = visualArrowSize(style) * 1.35 * dimScale;
        const lineLength = lineStart.distanceTo(lineEnd);
        if (estimatedTextWidth + 2 * (fitMargin + arrowClearance) > lineLength) {
            textPoint.copy(lineEnd).addScaledVector(dir, arrowClearance + fitMargin + estimatedTextWidth * 0.5);
        }
        mapDimensionGeometryToWorld(segs,textPoint,arrowFaces,dimensionFrame);
        return makeEntity(segs,text,textPoint,
            {type:diameter?'diameter':'radius',center:worldPoints.center.toArray(),radius:radius,location:worldPoints.location.toArray(),textRotation:Math.atan2(dir.y,dir.x),workPlane:dimensionFrame.name,workPlaneOrigin:dimensionFrame.origin.toArray()},style,arrowFaces);
    }
    function createOrdinate(point, location, axis, styleOverride) {
        const worldPoints = { point:vec(point), location:vec(location) };
        const dimensionFrame = getDimensionFrame(styleOverride && styleOverride.workPlane, styleOverride && styleOverride.workPlaneOrigin);
        point=toDimensionPlane(worldPoints.point,dimensionFrame);
        location=toDimensionPlane(worldPoints.location,dimensionFrame);
        const style=Object.assign(currentStyle(),styleOverride||{});
        const elbow=new THREE.Vector3(location.x,point.y,point.z);
        const end=location.clone();
        const segs=[[point,elbow],[elbow,end]];
        const val=axis==='Y'?point.y:point.x;
        const text=style.textOverride || `${axis}=${formatLinear(val,style)}`;
        const textPoint=end.clone().add(new THREE.Vector3(0,visualTextHeight(style)*(Number(style.dimensionScale)||1),0));
        mapDimensionGeometryToWorld(segs,textPoint,null,dimensionFrame);
        return makeEntity(segs,text,textPoint,{type:'ordinate',point:worldPoints.point.toArray(),location:worldPoints.location.toArray(),axis:axis,textRotation:Math.atan2(end.y-elbow.y,end.x-elbow.x),workPlane:dimensionFrame.name,workPlaneOrigin:dimensionFrame.origin.toArray()},style);
    }
    function createCenterMark(center, radius) {
        const worldCenter=vec(center);
        const dimensionFrame=getDimensionFrame();
        center=toDimensionPlane(worldCenter,dimensionFrame);
        radius=Math.abs(Number(radius)||5);
        const size=Math.max(radius*0.18,(Number(currentStyle().textHeight)||2.5)*(Number(currentStyle().dimensionScale)||1));
        const segs=[
            [new THREE.Vector3(center.x-size,center.y,center.z),new THREE.Vector3(center.x+size,center.y,center.z)],
            [new THREE.Vector3(center.x,center.y-size,center.z),new THREE.Vector3(center.x,center.y+size,center.z)]
        ];
        mapDimensionGeometryToWorld(segs,center,null,dimensionFrame);
        const entity=makeEntity(segs,'',center,{type:'center',center:worldCenter.toArray(),radius:radius,workPlane:dimensionFrame.name,workPlaneOrigin:dimensionFrame.origin.toArray()});
        const child=entity.children[0]; if(child){entity.remove(child);child.material.map.dispose();child.material.dispose();}
        entity.userData.dimensionText='';
        return entity;
    }
    function add(entity, context) { if (entity && context) context.addEntity(entity); return entity; }

    function ensureDialogStyles() {
        if (document.getElementById('safar-cad-dialog-styles')) return;
        const style = document.createElement('style');
        style.id = 'safar-cad-dialog-styles';
        style.textContent = `
        #cad-dimension-dialog{position:fixed;inset:0;z-index:25000;display:flex;align-items:center;justify-content:center;padding:22px;background:rgba(4,8,14,.76);backdrop-filter:blur(5px);font:13px Inter,Segoe UI,Arial,sans-serif;color:#e7edf5}
        #cad-dimension-dialog .safar-dialog{width:min(1080px,96vw);max-height:min(90vh,900px);display:flex;flex-direction:column;overflow:hidden;background:#171d26;border:1px solid #394555;border-radius:12px;box-shadow:0 24px 80px rgba(0,0,0,.55)}
        #cad-dimension-dialog .safar-head{display:flex;align-items:center;justify-content:space-between;padding:17px 20px;background:linear-gradient(120deg,#202b39,#19212c);border-bottom:1px solid #344253}
        #cad-dimension-dialog .safar-title{font-size:16px;font-weight:650;letter-spacing:.2px;color:#f4f7fb}
        #cad-dimension-dialog .safar-subtitle{font-size:11px;color:#93a4b8;margin-top:4px}
        #cad-dimension-dialog .safar-close{width:32px;height:32px;border:1px solid #465467;border-radius:7px;background:#222d3a;color:#cbd5e1;font-size:20px;line-height:1;cursor:pointer}
        #cad-dimension-dialog .safar-close:hover{background:#9f343d;border-color:#c95b63;color:white}
        #cad-dimension-dialog .safar-body{padding:18px 20px;overflow:auto;min-height:220px}
        #cad-dimension-dialog .safar-footer{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:13px 20px;background:#141a22;border-top:1px solid #344253}
        #cad-dimension-dialog .safar-actions{display:flex;gap:8px;align-items:center}
        #cad-dimension-dialog .safar-btn{border:1px solid #46576b;border-radius:7px;background:#263344;color:#e5edf7;padding:8px 13px;font-size:12px;font-weight:600;cursor:pointer}
        #cad-dimension-dialog .safar-btn:hover{background:#33465d}
        #cad-dimension-dialog .safar-btn.primary{background:#176b9c;border-color:#2589c2;color:#fff}
        #cad-dimension-dialog .safar-btn.primary:hover{background:#2185bd}
        #cad-dimension-dialog .safar-btn.danger{background:#48262b;border-color:#754047;color:#ffdce0}
        #cad-dimension-dialog .safar-field{display:flex;flex-direction:column;gap:6px;min-width:0}
        #cad-dimension-dialog .safar-field>span{font-size:11px;font-weight:600;color:#aebdce}
        #cad-dimension-dialog input:not([type=checkbox]),#cad-dimension-dialog select{width:100%;min-width:0;box-sizing:border-box;background:#101720;color:#e7edf5;border:1px solid #3b4b5e;border-radius:6px;padding:8px 9px;font:12px Segoe UI,Arial,sans-serif;outline:none}
        #cad-dimension-dialog input:focus,#cad-dimension-dialog select:focus{border-color:#36a1d6;box-shadow:0 0 0 2px rgba(54,161,214,.15)}
        #cad-dimension-dialog input[type=color]{height:34px;padding:3px}
        #cad-dimension-dialog .safar-tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid #354355;margin-bottom:16px}
        #cad-dimension-dialog .safar-tab{border:0;border-bottom:2px solid transparent;background:transparent;color:#9eafc2;padding:10px 13px;font-size:12px;cursor:pointer}
        #cad-dimension-dialog .safar-tab.active{color:#eaf6ff;border-bottom-color:#35a2d6;background:rgba(53,162,214,.08)}
        #cad-dimension-dialog .safar-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13px 18px}
        #cad-dimension-dialog .safar-section-title{font-size:12px;color:#e4edf7;font-weight:700;margin:0 0 12px;padding-bottom:8px;border-bottom:1px solid #334154}
        #cad-dimension-dialog .safar-hint{font-size:11px;line-height:1.5;color:#8294a8}
        #cad-dimension-dialog .safar-manager{display:grid;grid-template-columns:220px minmax(0,1fr);gap:18px;min-height:440px}
        #cad-dimension-dialog .safar-sidebar{background:#121923;border:1px solid #2f3d4e;border-radius:8px;padding:12px}
        #cad-dimension-dialog .safar-style-list{display:flex;flex-direction:column;gap:4px;margin:10px 0}
        #cad-dimension-dialog .safar-style-item{padding:9px 10px;border:1px solid transparent;border-radius:6px;background:transparent;color:#bdc9d7;text-align:left;cursor:pointer}
        #cad-dimension-dialog .safar-style-item.active{background:#203b50;border-color:#28658a;color:#fff}
        #cad-dimension-dialog .safar-preview{margin-top:16px;padding:14px;border:1px solid #344456;border-radius:8px;background:#101720}
        #cad-dimension-dialog .safar-table-wrap{overflow:auto;border:1px solid #354456;border-radius:8px}
        #cad-dimension-dialog table{width:100%;border-collapse:collapse;min-width:760px;font-size:11px}
        #cad-dimension-dialog th{position:sticky;top:0;background:#222e3c;color:#aebdd0;text-align:left;font-weight:650;padding:10px 8px;border-bottom:1px solid #3b4b5e;white-space:nowrap}
        #cad-dimension-dialog td{padding:7px 8px;border-bottom:1px solid #2b3746;color:#d9e2ed;white-space:nowrap}
        #cad-dimension-dialog tr:hover td{background:#202d3b}
        #cad-dimension-dialog .safar-layer-control{max-width:130px}
        #cad-dimension-dialog .safar-status{font-size:11px;color:#8fc9e8;min-height:16px}
        @media(max-width:760px){#cad-dimension-dialog{padding:8px}#cad-dimension-dialog .safar-dialog{width:100%;max-height:96vh}#cad-dimension-dialog .safar-manager{grid-template-columns:1fr}#cad-dimension-dialog .safar-grid{grid-template-columns:1fr}#cad-dimension-dialog .safar-body{padding:12px}}
        `;
        document.head.appendChild(style);
    }
    function openDialog(title, subtitle='Professional CAD settings') {
        ensureDialogStyles();
        const old=document.getElementById('cad-dimension-dialog'); if(old)old.remove();
        const overlay=document.createElement('div'); overlay.id='cad-dimension-dialog';
        const panel=document.createElement('section'); panel.className='safar-dialog'; panel.setAttribute('role','dialog'); panel.setAttribute('aria-modal','true');
        const header=document.createElement('header'); header.className='safar-head';
        const titleWrap=document.createElement('div');
        const heading=document.createElement('div'); heading.className='safar-title'; heading.textContent=title;
        const sub=document.createElement('div'); sub.className='safar-subtitle'; sub.textContent=subtitle;
        titleWrap.append(heading,sub);
        const closeX=document.createElement('button'); closeX.className='safar-close'; closeX.type='button'; closeX.title='Close (Esc)'; closeX.setAttribute('aria-label','Close'); closeX.textContent='×';
        header.append(titleWrap,closeX);
        const body=document.createElement('div'); body.className='safar-body';
        const footer=document.createElement('footer'); footer.className='safar-footer';
        const hint=document.createElement('div'); hint.className='safar-hint'; hint.textContent='Changes are stored in this browser profile.';
        const actions=document.createElement('div'); actions.className='safar-actions'; footer.append(hint,actions);
        panel.append(header,body,footer); overlay.append(panel); document.body.append(overlay);
        let closed=false;
        const close=()=>{if(closed)return;closed=true;document.removeEventListener('keydown',onKey,true);overlay.remove();};
        const onKey=e=>{if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();close();}};
        document.addEventListener('keydown',onKey,true);
        closeX.addEventListener('click',close);
        overlay.addEventListener('mousedown',e=>{if(e.target===overlay)close();});
        const addButton=(text,primary,fn,kind='')=>{const b=document.createElement('button');b.type='button';b.className='safar-btn'+(primary?' primary':'')+(kind?' '+kind:'');b.textContent=text;b.addEventListener('click',fn);actions.append(b);return b;};
        const field=(parent,label,control)=>{const wrap=document.createElement('label');wrap.className='safar-field';const cap=document.createElement('span');cap.textContent=label;wrap.append(cap,control);parent.append(wrap);return control;};
        const input=(value,type='text',step='any')=>{const el=document.createElement('input');el.type=type;el.value=value??'';if(type==='number')el.step=step;return el;};
        const select=(value,options)=>{const el=document.createElement('select');options.forEach(v=>{const op=document.createElement('option');op.value=String(v);op.textContent=String(v);el.append(op);});el.value=String(value);return el;};
        const section=(parent,titleText)=>{const h=document.createElement('h3');h.className='safar-section-title';h.textContent=titleText;parent.append(h);};
        return {overlay,panel,body,actions,footer,close,button:addButton,field,input,select,section};
    }
    function openStyleManager() {
        const ui=openDialog('Dimension Style Manager','Create, organize and apply reusable dimension standards');
        const manager=document.createElement('div');manager.className='safar-manager';ui.body.append(manager);
        const sidebar=document.createElement('aside');sidebar.className='safar-sidebar';
        const main=document.createElement('div');manager.append(sidebar,main);
        const styleHead=document.createElement('div');styleHead.className='safar-section-title';styleHead.textContent='Available styles';sidebar.append(styleHead);
        const styleList=document.createElement('div');styleList.className='safar-style-list';sidebar.append(styleList);
        const styleStatus=document.createElement('div');styleStatus.className='safar-status';sidebar.append(styleStatus);
        const tabs=document.createElement('div');tabs.className='safar-tabs';main.append(tabs);
        const panel=document.createElement('div');main.append(panel);
        const preview=document.createElement('div');preview.className='safar-preview';preview.innerHTML='<div class="safar-section-title">Preview</div><svg viewBox="0 0 560 88" width="100%" height="88" role="img" aria-label="Dimension style preview"><path d="M70 55V25 M470 55V25 M70 38H470 M70 33L82 38L70 43 M470 33L458 38L470 43" fill="none" stroke="#5bc0e8" stroke-width="1.5"/><text x="270" y="27" fill="#e9f2fa" text-anchor="middle" font-size="14">2500</text><path d="M70 55H470" stroke="#7891a8" stroke-width="1"/></svg><div class="safar-hint">Illustrative preview. Actual dimensions use the selected style and drawing scale.</div>';
        panel.append(preview);
        const tabNames=['Lines','Symbols & Arrows','Text','Fit','Primary Units','Grid Annotation'];
        const specs={
          'Grid Annotation':[['bubbleRadius','Bubble radius','number'],['bubbleOffset','Bubble offset from grid end','number'],['labelTextSize','Grid number / letter size','number']],
          'Lines':[['layer','Dimension layer','select',()=>Object.keys(settings.layers)],['dimensionColor','Dimension line colour','color'],['extensionColor','Extension line colour','color'],['lineweight','Lineweight','select',()=>['ByLayer','Default','0.00','0.05','0.09','0.13','0.15','0.18','0.20','0.25','0.30','0.35','0.40','0.50','0.53','0.60','0.70','0.80','1.00','1.06','1.20','1.40','1.58','2.00','2.11']],['linetype','Linetype','select',()=>['ByLayer','Continuous','Dashed','Hidden','Center','Dotted']],['extensionOffset','Extension line offset','number'],['extensionOvershoot','Extension line overshoot','number']],
          'Symbols & Arrows':[['arrowType','Arrowhead type','select',()=>['Closed filled','Open','Dot','Architectural tick']],['arrowSize','Arrow size','number'],['centerMarkSize','Center mark size','number'],['textGap','Text gap','number']],
          'Text':[
                ['textFont','Text font','select',()=>[
                    'Arial',
                    'Arial Narrow',
                    'Calibri',
                    'Tahoma',
                    'Verdana',
                    'Times New Roman',
                    'Consolas'
                ]],

                ['textHeight','Text height','number'],
                ['textColor','Text colour','color'],

                ['textPlacement','Text placement','select',()=>[
                    'On line',
                    'Below',
                    'Above'
                ]],

                ['textOrientation','Text orientation','select',()=>[
                    'Along dimension line',
                    'Inclined',
                    'Vertical',
                    'Horizontal',
                    'Perpendicular to dimension line'
                ]],

                ['textStyle','Text style','text']
            ],
          'Fit':[['dimensionScale','Overall dimension scale','number'],['scale','Measurement scale factor','number'],['fitMode','Fit preference','select',()=>['Best fit','Text only','Arrows only','Always keep text between extension lines']],['textOutside','Allow text outside','select',()=>['true','false']],['arrowsOutside','Allow arrows outside','select',()=>['true','false']]],
          'Primary Units':[['linearFormat','Linear unit format','select',()=>['Decimal','Architectural','Engineering','Fractional','Scientific']],['displayUnit','Display unit','select',()=>['mm','cm','m','inch','ft']],['precision','Linear precision','select',()=>['0','1','2','3','4','5','6','7','8']],['angularFormat','Angular unit format','select',()=>['Decimal Degrees','Degrees Minutes Seconds','Gradians','Radians']],['angularPrecision','Angular precision','select',()=>['0','1','2','3','4','5','6']],['prefix','Text prefix','text'],['suffix','Text suffix','text']]
        };
        let activeTab=tabNames[0], activeName=settings.currentStyle;
        const controls={};
        function controlFor(key,kind,value){let el;if(kind==='select')el=ui.select(value,specs[activeTab].find(x=>x[0]===key)[3]());else if(kind==='number')el=ui.input(value,'number');else if(kind==='color'){el=ui.input(value&&value.startsWith('#')?value:getLayer(style.layer).color,'color');}else el=ui.input(value);return el;}
        function current(){return settings.styles[activeName]||currentStyle();}
        function saveVisibleToStyle(){
          const isGridTab=activeTab==='Grid Annotation';
          const target=Object.assign({},isGridTab?(settings.grid||defaults.grid):(settings.styles[activeName]||currentStyle()));
          Object.keys(controls).forEach(k=>{const el=controls[k];let v=el && el.mode ? (el.mode.value==='Custom'?el.color.value:el.mode.value) : el.value;if(k==='precision'||k==='angularPrecision')v=Number(v);if(['arrowSize','centerMarkSize','textGap','textHeight','dimensionScale','scale','extensionOffset','extensionOvershoot','bubbleRadius','bubbleOffset','labelTextSize'].includes(k)){v=Number(v);if(!Number.isFinite(v)||v<=0)v=Number(target[k])||1;}
          if(k==='lineweight')v=v==='Default'?0.25:(v==='ByLayer'?'ByLayer':Number(v));
          if(k==='textOutside'||k==='arrowsOutside')v=v==='true';target[k]=v;});
          if(isGridTab) settings.grid=target; else settings.styles[activeName]=target;
        }
        function renderTabs(){tabs.innerHTML='';tabNames.forEach(t=>{const b=document.createElement('button');b.type='button';b.className='safar-tab'+(t===activeTab?' active':'');b.textContent=t;b.onclick=()=>{saveVisibleToStyle();activeTab=t;renderTabs();renderFields();};tabs.append(b);});}
        function renderFields(){panel.querySelectorAll('.safar-fields').forEach(x=>x.remove());const grid=document.createElement('div');grid.className='safar-grid safar-fields';const st=activeTab==='Grid Annotation'?(settings.grid||defaults.grid):current();Object.keys(controls).forEach(k=>delete controls[k]);specs[activeTab].forEach(([key,label,kind])=>{let value=st[key];if(value===undefined){value=key==='centerMarkSize'?2.5:key==='fitMode'?'Best fit':key==='textOrientation'?'Along dimension line':key==='textOutside'||key==='arrowsOutside'?'true':'';}let el;if(kind==='select')el=ui.select(value,specs[activeTab].find(x=>x[0]===key)[3]());else if(kind==='number')el=ui.input(value,'number');else if(kind==='color'){const wrap=document.createElement('div');wrap.style.cssText='display:grid;grid-template-columns:110px 1fr;gap:7px';const mode=ui.select(String(value).startsWith('#')?'Custom':(value||'ByLayer'),['ByLayer','ByBlock','Custom']);const color=ui.input(String(value).startsWith('#')?value:getLayer(st.layer).color,'color');color.disabled=mode.value!=='Custom';mode.onchange=()=>{color.disabled=mode.value!=='Custom';};wrap.append(mode,color);el={mode,color};}else el=ui.input(value);controls[key]=el;
          if (kind === 'number') {
            el.step = 'any';
            el.min = '0';
            el.addEventListener('input', () => {
              const n = Number(el.value);
              if (Number.isFinite(n) && n > 0) {
                if (activeTab === 'Grid Annotation') {
                  settings.grid = Object.assign({}, settings.grid || defaults.grid, { [key]: n });
                  try { if (global.SafarEdgeGridSystem && global.SafarEdgeGridSystem.refreshAll) global.SafarEdgeGridSystem.refreshAll(); } catch (_) {}
                } else {
                  settings.styles[activeName] = Object.assign({}, settings.styles[activeName] || current(), { [key]: n });
                }
                styleStatus.textContent = key === 'textHeight'
                  ? `Text height: ${n} (display factor ×${DIMENSION_TEXT_DISPLAY_FACTOR})`
                  : key === 'arrowSize'
                    ? `Arrow size: ${n} (display factor ×${DIMENSION_ARROW_DISPLAY_FACTOR}); independent of text height.`
                    : `${label}: ${n}${activeTab === 'Grid Annotation' ? ' (grid annotations refreshed)' : ''}`;
              }
            });
          }
          ui.field(grid,label,el);
        });panel.insertBefore(grid,preview);}
        function renderStyleList(){styleList.innerHTML='';Object.keys(settings.styles).sort().forEach(n=>{const b=document.createElement('button');b.type='button';b.className='safar-style-item'+(n===activeName?' active':'');b.textContent=n+(n===settings.currentStyle?'  ✓':'');b.onclick=()=>{saveVisibleToStyle();activeName=n;renderStyleList();renderFields();};styleList.append(b);});}
        ui.button('New style',false,()=>{saveVisibleToStyle();const n=global.prompt('New dimension style name:','CUSTOM');if(!n)return;if(settings.styles[n]){styleStatus.textContent='That style name already exists.';return;}settings.styles[n]=Object.assign({},current(),{name:n});activeName=n;renderStyleList();renderFields();});
        ui.button('Rename',false,()=>{if(activeName==='ISO-25'){styleStatus.textContent='The standard ISO-25 style is protected.';return;}const n=global.prompt('Rename style:',activeName);if(!n||settings.styles[n])return;saveVisibleToStyle();settings.styles[n]=Object.assign({},settings.styles[activeName],{name:n});delete settings.styles[activeName];if(settings.currentStyle===activeName)settings.currentStyle=n;activeName=n;renderStyleList();renderFields();});
        ui.button('Delete',false,()=>{if(activeName==='ISO-25'){styleStatus.textContent='The standard ISO-25 style cannot be deleted.';return;}if(!global.confirm(`Delete dimension style ${activeName}?`))return;delete settings.styles[activeName];activeName=settings.currentStyle in settings.styles?settings.currentStyle:'ISO-25';renderStyleList();renderFields();});
        ui.button('Close',false,ui.close);
        ui.button('Set Current & Apply',true,()=>{saveVisibleToStyle();if(activeTab!=='Grid Annotation')settings.currentStyle=activeName;save();markProjectDirty();ui.close();refreshAll();try{if(global.SafarEdgeGridSystem&&global.SafarEdgeGridSystem.refreshAll)global.SafarEdgeGridSystem.refreshAll();}catch(_){}if(global.notify)global.notify(activeTab==='Grid Annotation'?'Grid annotation settings applied.':`Dimension style ${activeName} is current.`);});
        renderTabs();renderStyleList();renderFields();
    }
    function getActiveDimensionWorkPlane() {
        try {
            const plane = global.SafarEdge3D &&
                typeof global.SafarEdge3D.getWorkPlane === 'function'
                ? String(global.SafarEdge3D.getWorkPlane() || 'XY').toUpperCase()
                : 'XY';
            return ['XY', 'XZ', 'YZ', 'ISO'].includes(plane) ? plane : 'XY';
        } catch (_) { return 'XY'; }
    }

    function setActiveWorkPlane(plane) {
        const next = String(plane || getActiveDimensionWorkPlane()).toUpperCase();
        if (!['XY', 'XZ', 'YZ', 'ISO'].includes(next)) return false;
        try {
            const context = CAD.createContext();
            const objects = context.getObjects();

            // ISO-only dimensions are for quick visual verification. Remove
            // them as soon as the user returns to an orthographic work plane.
            if (next !== 'ISO') {
                objects.filter(object => object && object.userData &&
                    object.userData.type === 'dimension' &&
                    object.userData.isIsoTemporaryDimension === true
                ).forEach(object => context.removeEntity(object));
            }

            context.getObjects().forEach(object => {
                if (!object || !object.userData || object.userData.type !== 'dimension') return;
                const data = object.userData.dimensionData || {};
                const dimensionPlane = String(
                    data.workPlane || object.userData.workPlane || 'XY'
                ).toUpperCase();
                const layer = getLayer(object.userData.layer || 'DIMENSION');
                object.userData.workPlane = dimensionPlane;
                object.visible = layer.visible !== false && layer.frozen !== true && dimensionPlane === next;
            });
            return true;
        } catch (error) {
            console.warn('SAFAR EDGE: dimension plane visibility update failed.', error);
            return false;
        }
    }

    function applyLayerState(entity) {
        if (!entity) return;
        entity.userData = entity.userData || {};
        const layerName = entity.userData.layer || '0';
        const layer = getLayer(layerName);
        entity.userData.layer = layerName;
        entity.userData.layerLocked = layer.locked === true;
        entity.userData.layerLineweight = layer.lineweight;
        const overrides = entity.userData.propertyOverrides || {};
        const overrideLineweight = overrides.lineweight;

        const hasExplicitLineweight =
            overrideLineweight != null &&
            String(overrideLineweight).toLowerCase() !== 'bylayer' &&
            Number.isFinite(Number(overrideLineweight));

        entity.userData.layerLineweight = Number(layer.lineweight) || 0;

        entity.userData.effectiveLineweight = hasExplicitLineweight
            ? Number(overrideLineweight)
            : (Number(layer.lineweight) || 0);
        entity.userData.effectiveLinetype = entity.userData.propertyOverrides && entity.userData.propertyOverrides.linetype || layer.linetype || 'Continuous';
        entity.userData.layerLinetype = layer.linetype || 'Continuous';
        entity.userData.layerLinetypeFactor = Math.max(0.01, Number(layer.linetypeFactor) || 1);
        const layerIsVisible = layer.visible !== false && layer.frozen !== true;
        if (entity.userData.type === 'dimension') {
            const dimensionData = entity.userData.dimensionData || {};
            const dimensionPlane = String(
                dimensionData.workPlane || entity.userData.workPlane || 'XY'
            ).toUpperCase();
            entity.userData.workPlane = dimensionPlane;
            entity.visible = layerIsVisible && dimensionPlane === getActiveDimensionWorkPlane();
        } else {
            entity.visible = layerIsVisible;
        }

        // Ordinary CAD entities default to ByLayer. Imported entities can
        // explicitly opt out with colorMode:'Explicit' to preserve DXF colour.
        const colorMode = overrides.color ? 'Explicit' : (entity.userData.colorMode || (entity.userData.type === 'dimension' ? 'DimensionStyle' : 'ByLayer'));
        if ((colorMode === 'ByLayer' || colorMode === 'Explicit') && entity.userData.type !== 'dimension') {
            const layerColor = overrides.color || (layer.color || '#ffffff');
            const colorSystem = global.SafarEdgeColorSystem;
            const resolvedColor = colorSystem ? colorSystem.toHex(layerColor) : layerColor;
            const hex = new THREE.Color(resolvedColor).getHex();
            const effectiveLineweight = overrides.lineweight != null ? Number(overrides.lineweight) : Number(layer.lineweight);
            const effectiveLinetype = overrides.linetype || layer.linetype || 'Continuous';
            const linetypeFactor = Math.max(0.01, Number(overrides.linetypeFactor != null ? overrides.linetypeFactor : layer.linetypeFactor) || 1);
            entity.userData.originalColor = hex;
            const applyMaterial = (node) => {
                // Grid bubble graphics are annotation symbols, not layer linework.
                // Do not convert their circular outline to the Grid layer's dashed pattern.
                if (node !== entity && node.userData && node.userData.isGridAnnotationGraphic) return;
                if (!node.material) return;
                const lineType = effectiveLinetype;
                const dashPatterns = {
                    Dashed: [8, 4], Dashed2: [16, 8], Hidden: [4, 3],
                    Center: [12, 3, 3, 3], Center2: [24, 6, 6, 6],
                    Dotted: [1, 3], 'Dash-Dot': [8, 3, 1, 3],
                    Phantom: [16, 3, 3, 3, 3, 3]
                };
                const dash = dashPatterns[lineType] ? dashPatterns[lineType].slice() : null;
                if (dash) dash.forEach((v, i) => dash[i] = v * linetypeFactor);
                const oldMaterials = Array.isArray(node.material) ? node.material : [node.material];
                const updated = oldMaterials.map(material => {
                    if (!material) return material;
                    const isLine = !!(node.isLine || node.isLineSegments || node.isLineLoop);
                    const wantsDash = isLine && !!dash;
                    const isDashed = !!material.isLineDashedMaterial;
                    if (wantsDash !== isDashed) {
                        const options = {
                            color: hex,
                            linewidth: effectiveLineweight || 1,
                            transparent: material.transparent,
                            opacity: material.opacity,
                            depthTest: material.depthTest,
                            depthWrite: material.depthWrite
                        };
                        if (wantsDash) {
                            options.dashSize = dash[0];
                            options.gapSize = dash[1];
                            const replacement = new THREE.LineDashedMaterial(options);
                            material.dispose();
                            return replacement;
                        }
                        const replacement = new THREE.LineBasicMaterial(options);
                        material.dispose();
                        return replacement;
                    }
                    if (material.color) material.color.setHex(hex);

                    if (isLine) {
                        material.linewidth = effectiveLineweight || 1;
                    }

                    if (wantsDash) {
                        material.dashSize = dash[0];
                        material.gapSize = dash[1];
                    }

                    material.userData = material.userData || {};
                    material.userData.cadLineweight = effectiveLineweight;
                    material.userData.cadLinetype = lineType;
                    material.userData.cadLinetypeFactor = linetypeFactor;
                    material.needsUpdate = true;
                    return material;
                });
                node.material = Array.isArray(node.material) ? updated : updated[0];
                // Three.js dashed lines require cumulative line distances.
                if (dash && typeof node.computeLineDistances === 'function') node.computeLineDistances();
                // Preserve plot metadata even on platforms where WebGL ignores linewidth.
                const finalMaterials = Array.isArray(node.material) ? node.material : [node.material];
                finalMaterials.forEach(material => {
                    if (!material) return;
                    material.userData = material.userData || {};
                    material.userData.cadLineweight = effectiveLineweight;
                    material.userData.cadLinetype = lineType;
                    material.userData.cadLinetypeFactor = linetypeFactor;
                });
            };
            if (typeof entity.traverse === 'function') entity.traverse(applyMaterial);
            else applyMaterial(entity);
        }
    }
    function applyLayerStates() {
        try { CAD.createContext().getObjects().forEach(applyLayerState); } catch (_) {}
        if (global.SafarEdgeMeasurements &&
            typeof global.SafarEdgeMeasurements.scheduleSync === 'function') {
            global.SafarEdgeMeasurements.scheduleSync();
        }
    }

    function notifyCurrentLayerChanged() {
        global.dispatchEvent(new CustomEvent('safar:current-layer-changed', {
            detail: { currentLayer: settings.currentLayer }
        }));
    }

    function openLayerManager() {
        const ui=openDialog('Layer Properties Manager','Organize drawing layers, appearance and layer state');
        const toolbar=document.createElement('div');toolbar.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px';ui.body.append(toolbar);
        const tableWrap=document.createElement('div');tableWrap.className='safar-table-wrap';ui.body.append(tableWrap);
        const table=document.createElement('table');tableWrap.append(table);
        const head=document.createElement('thead');head.innerHTML='<tr><th>Current</th><th>Layer</th><th>Measure</th><th>On</th><th>Freeze</th><th>Lock</th><th>Colour</th><th>Linetype</th><th>Linetype Scale</th><th>Lineweight</th><th>Plot</th></tr>';table.append(head);
        const body=document.createElement('tbody');table.append(body);
        let selected=settings.currentLayer||'0';
        function redraw(){body.innerHTML='';Object.keys(settings.layers).forEach(name=>{const l=settings.layers[name];const tr=document.createElement('tr');const td=(node)=>{const c=document.createElement('td');c.append(node);tr.append(c);return c;};
            const radio=document.createElement('input');radio.type='radio';radio.name='safar-current-layer';radio.checked=selected===name;radio.onchange=()=>{selected=name;};td(radio);
            const nm=document.createElement('strong');nm.textContent=name;td(nm);
            const measure=document.createElement('input');measure.type='checkbox';measure.checked=l.measure!==false;measure.title='Include objects on this layer in measurement takeoff';measure.onchange=()=>{l.measure=measure.checked;save();markProjectDirty();applyLayerStates();};td(measure);
            [['visible','On'],['frozen','Freeze'],['locked','Lock']].forEach(([key])=>{const cb=document.createElement('input');cb.type='checkbox';cb.checked=l[key]!==false;cb.onchange=()=>{l[key]=cb.checked;save();markProjectDirty();applyLayerStates();};td(cb);});
            const colourCell=td(document.createElement('button'));
            const colourButton=colourCell.firstChild;
            colourButton.type='button';
            colourButton.className='safar-layer-colour-button';
            colourButton.title='Choose layer colour';
            colourButton.setAttribute('aria-label',`Choose colour for layer ${name}`);
            const currentLayerColour=global.SafarEdgeColorSystem
                ? global.SafarEdgeColorSystem.toHex(l.color||'#ffffff')
                : (l.color||'#ffffff');
            colourButton.style.setProperty('--safar-layer-colour',currentLayerColour);
            colourButton.innerHTML='<span class="safar-layer-colour-chip"></span><span class="safar-layer-colour-value"></span>';
            colourButton.querySelector('.safar-layer-colour-value').textContent=currentLayerColour.toUpperCase();
            colourButton.onclick=()=>{
                if(!global.SafarEdgeLayerColourPalette){
                    global.alert('SAFAR EDGE colour palette is not loaded. Please refresh the CAD workspace.');
                    return;
                }
                global.SafarEdgeLayerColourPalette.open(colourButton,currentLayerColour,(chosenColour)=>{
                    l.color=chosenColour;
                    l.materialPreset='';
                    colourButton.style.setProperty('--safar-layer-colour',chosenColour);
                    colourButton.querySelector('.safar-layer-colour-value').textContent=chosenColour.toUpperCase();
                    save();
                    markProjectDirty();
                    applyLayerStates();
                    refreshAll();
                });
            };
            const lt=document.createElement('select');lt.className='safar-layer-control';['Continuous','Dashed','Dashed2','Hidden','Center','Center2','Dotted','Dash-Dot','Phantom'].forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v;lt.append(o);});lt.value=l.linetype||'Continuous';lt.onchange=()=>{l.linetype=lt.value;save();markProjectDirty();applyLayerStates();refreshAll();};td(lt);
            const factor=document.createElement('input');factor.type='number';factor.min='0.01';factor.max='100';factor.step='0.1';factor.value=String(Math.max(0.01,Number(l.linetypeFactor)||1));factor.title='Linetype scale factor (1 = standard pattern)';factor.className='safar-layer-control';factor.style.width='82px';factor.onchange=()=>{const value=Number(factor.value);if(!Number.isFinite(value)||value<=0){factor.value=String(l.linetypeFactor||1);return;}l.linetypeFactor=Math.max(0.01,Math.min(100,value));factor.value=String(l.linetypeFactor);save();markProjectDirty();applyLayerStates();refreshAll();};td(factor);
            const lw=document.createElement('select');lw.className='safar-layer-control';['Default','0.00','0.05','0.09','0.13','0.15','0.18','0.20','0.25','0.30','0.35','0.40','0.50','0.53','0.60','0.70','0.80','1.00','1.06','1.20','1.40','1.58','2.00','2.11'].forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v==='Default'?v:v+' mm';lw.append(o);});lw.value=String(l.lineweight||'Default');
            lw.onchange=()=>{
                l.lineweight=lw.value==='Default'?0.25:Number(lw.value);
                save();
                markProjectDirty();
                applyLayerStates();
                refreshAll();
            };
            td(lw);
            const plot=document.createElement('input');plot.type='checkbox';plot.checked=l.plot!==false;plot.title='Include this layer when plotting';plot.onchange=()=>{l.plot=plot.checked;save();markProjectDirty();applyLayerStates();};td(plot);
            body.append(tr);
        });}
        const toolBtn=(text,fn,primary=false)=>{const b=document.createElement('button');b.type='button';b.className='safar-btn'+(primary?' primary':'');b.textContent=text;b.onclick=fn;toolbar.append(b);};
        toolBtn('Grid Labels',()=>{if(global.SafarEdgeGridSystem)global.SafarEdgeGridSystem.openGridManager();else global.alert('Grid system is not ready.');});
        toolBtn('New layer',()=>{const n=global.prompt('New layer name:','LAYER-'+(Object.keys(settings.layers).length));if(!n||settings.layers[n])return;settings.layers[n]={name:n,color:'#ffffff',materialPreset:'',lineweight:0.25,linetype:'Continuous',linetypeFactor:1,visible:true,frozen:false,locked:false,plot:true};selected=n;redraw();save();markProjectDirty();});
        toolBtn('Set current',()=>{
            settings.currentLayer = selected;
            save();
            markProjectDirty();
            applyLayerStates();
            notifyCurrentLayerChanged();
            if (global.notify) global.notify(`Current layer: ${selected}`);
            redraw();
        });
        toolBtn('Rename',()=>{
            if(selected==='0'||selected==='Grid'){
                global.alert('The standard Grid layer name is protected.');
                return;
            }

            const oldName=selected;
            const n=global.prompt('Rename layer:',oldName);
            if(!n||settings.layers[n]) return;

            settings.layers[n]=Object.assign({},settings.layers[oldName],{name:n});
            delete settings.layers[oldName];

            const currentLayerRenamed = settings.currentLayer === oldName;
            if(currentLayerRenamed) settings.currentLayer=n;

            try {
                CAD.createContext().getObjects().forEach(o=>{
                    if(o.userData&&o.userData.layer===oldName) o.userData.layer=n;
                });
            } catch(_) {}

            selected=n;
            save();
            markProjectDirty();
            redraw();
            applyLayerStates();

            if(currentLayerRenamed) notifyCurrentLayerChanged();
        });
        toolBtn('Delete',()=>{
            if(selected==='0'||selected==='Grid'){
                global.alert('The standard Grid layer cannot be deleted.');
                return;
            }

            if(!global.confirm(`Delete layer ${selected}?`)) return;

            const oldName=selected;
            const currentLayerDeleted = settings.currentLayer === oldName;

            delete settings.layers[oldName];

            try {
                CAD.createContext().getObjects().forEach(o=>{
                    if(o.userData&&o.userData.layer===oldName) o.userData.layer='0';
                });
            } catch(_) {}

            if(currentLayerDeleted) settings.currentLayer='0';

            selected=settings.currentLayer;
            save();
            markProjectDirty();
            redraw();
            applyLayerStates();

            if(currentLayerDeleted) notifyCurrentLayerChanged();
        },false);
        const status=document.createElement('div');status.className='safar-status';status.style.marginTop='10px';status.textContent='Layer properties are stored with the dimension/layer settings profile.';ui.body.append(status);
        ui.button('Close',false,ui.close);
            ui.button('Apply & Close',true,()=>{
                settings.currentLayer=selected;
                save();
                markProjectDirty();
                applyLayerStates();
                notifyCurrentLayerChanged();
                ui.close();
                refreshAll();
            });
        redraw();
    }
    function refreshEntity(entity, useCurrent) {
        if(!entity||!entity.userData||entity.userData.type!=='dimension')return;
        const data=entity.userData.dimensionData||{};
        const style=Object.assign({},useCurrent?currentStyle():(settings.styles[entity.userData.styleName]||entity.userData.styleSnapshot||currentStyle()));
        style.textOverride = entity.userData.textOverride || '';
        style.workPlane = (data && data.workPlane) || 'XY';
        style.workPlaneOrigin = (data && Array.isArray(data.workPlaneOrigin))
            ? data.workPlaneOrigin.slice() : undefined;
        let fresh=null;
        if(data.type==='linear'||data.type==='aligned')fresh=createLinear(vec(data.p1),vec(data.p2),vec(data.location),data.type==='aligned',style);
        else if(data.type==='angular')fresh=createAngular(vec(data.vertex),vec(data.ray1),vec(data.ray2),vec(data.arcPoint),style);
        else if(data.type==='radius'||data.type==='diameter')fresh=createRadial(vec(data.center),data.radius,vec(data.location),data.type==='diameter',style);
        else if(data.type==='ordinate')fresh=createOrdinate(vec(data.point),vec(data.location),data.axis,style);
        if(!fresh)return;

        // Restore manually stretched extension-line free endpoints.
        const savedTips = Array.isArray(data.extensionFreeTips)
            ? data.extensionFreeTips
            : [];

        if (savedTips.length) {
            const extension = fresh.children.find(child =>
                child.userData && child.userData.isDimensionExtension
            );

            const attribute = extension &&
                extension.geometry &&
                extension.geometry.getAttribute('position');

            if (attribute) {
                savedTips.forEach(saved => {
                    if (
                        !saved ||
                        !Number.isInteger(saved.index) ||
                        !Array.isArray(saved.point) ||
                        saved.point.length < 3 ||
                        saved.index < 0 ||
                        saved.index >= attribute.count
                    ) return;

                    attribute.setXYZ(
                        saved.index,
                        Number(saved.point[0]),
                        Number(saved.point[1]),
                        Number(saved.point[2])
                    );
                });

                attribute.needsUpdate = true;
                extension.geometry.computeBoundingBox();
                extension.geometry.computeBoundingSphere();
            }
        }

        // Keep the dimension attached to its existing scene parent
        // while replacing its geometry and child objects.
        const parent = entity.parent;
        if (entity.geometry) entity.geometry.dispose();
        if (entity.material) entity.material.dispose();
        // Remove old dimension graphics, but preserve the wide-line
        // rendering overlay attached to the original dimension object.
        entity.children.slice().forEach(c => {
            const isWideLineOverlay =
                c.name === 'SAFAR_EDGE_WIDE_LINE_VISUAL' ||
                (c.userData && c.userData.safarWideLineVisual === true);

            if (isWideLineOverlay) {
                return;
            }

            entity.remove(c);

            if (c.geometry && typeof c.geometry.dispose === 'function') {
                c.geometry.dispose();
            }

            if (c.material) {
                const materials = Array.isArray(c.material)
                    ? c.material
                    : [c.material];

                materials.forEach(m => {
                    if (!m) return;
                    if (m.map) m.map.dispose();
                    m.dispose();
                });
            }
        });
        entity.geometry = fresh.geometry;
        entity.material = fresh.material;
        entity.userData = fresh.userData;

        // Preserve independently positioned dimension text.
        if (
            Array.isArray(data.textPosition) &&
            data.textPosition.length >= 2
        ) {
            entity.userData.dimensionData.textPosition =
                data.textPosition.slice();

            const textSprite = fresh.children.find(child =>
                child.userData && child.userData.isDimensionText
            );

            if (textSprite) {
                textSprite.position.fromArray(data.textPosition);
            }
        }

        while (fresh.children.length) {
            const child = fresh.children[0];
            fresh.remove(child);
            entity.add(child);
            child.updateMatrixWorld(true);
        }

        // Force the rebuilt dimension and all its children to update.
        entity.visible = fresh.visible !== false;
        entity.updateMatrixWorld(true);

        if (entity.parent) {
            entity.parent.updateMatrixWorld(true);
        }
        // The entity was never detached from the scene.
        entity.updateMatrixWorld(true);

        if (entity.geometry) {
            entity.geometry.computeBoundingBox();
            entity.geometry.computeBoundingSphere();

            const position = entity.geometry.getAttribute('position');
            if (position) position.needsUpdate = true;
        }

        if (entity.material) entity.material.needsUpdate = true;

        fresh.geometry = null;
        fresh.material = null;
        // Re-apply both layer state and active-plane visibility after rebuilding.
        applyLayerState(entity);
    }
    function refreshAll() {
        const ctx=CAD.createContext();
        ctx.getObjects().filter(o=>o.userData&&o.userData.type==='dimension').forEach(o=>refreshEntity(o,true));
    }

    function setTextOverride(entity, text) {
        if(!entity||!entity.userData||entity.userData.type!=='dimension')return false;
        const style=Object.assign(currentStyle(),entity.userData.styleSnapshot||{});
        const color=resolveColor(style.textColor,entity.userData.layer||style.layer);
        const old=entity.children.find(c=>c.userData&&c.userData.isDimensionText);
        if(old){entity.remove(old);if(old.material){if(old.material.map)old.material.map.dispose();old.material.dispose();}}
        entity.userData.textOverride=String(text||'');
        markProjectDirty();
        if(!text){refreshEntity(entity,true);return true;}
        entity.userData.dimensionText=String(text);
        const pos=new THREE.Vector3();
        entity.geometry.computeBoundingBox();
        const b=entity.geometry.boundingBox;
        if(b)pos.set((b.min.x+b.max.x)/2,(b.min.y+b.max.y)/2+visualTextHeight(style)*0.7,0);
        const overrideSprite = makeTextSprite(String(text),pos,style,color);
        overrideSprite.material.rotation = getDimensionTextRotation(style, entity.userData.dimensionData || {});
        entity.add(overrideSprite);
        return true;
    }
    function openUnitsManager() {
        const ui=openDialog('Drawing Units','Configure drawing measurement, insertion scale and angular conventions');
        const units=Object.assign({},defaults.units,settings.units||{});
        const tabs=document.createElement('div');tabs.className='safar-tabs';ui.body.append(tabs);
        const content=document.createElement('div');content.className='safar-grid';ui.body.append(content);
        const controls={};
        const groups={
          'Length':[['lengthType','Length type',['Decimal','Architectural','Engineering','Fractional','Scientific']],['lengthPrecision','Length precision',['0','1','2','3','4','5','6','7','8']],['insertionScale','Insertion scale',['Unitless','Millimeters','Centimeters','Meters','Inches','Feet','US Survey Feet']]],
          'Angle':[['angleType','Angle type',['Decimal Degrees','Degrees Minutes Seconds','Gradians','Radians']],['anglePrecision','Angular precision',['0','1','2','3','4','5','6']],['clockwise','Clockwise angles',['false','true']]]
        };
        let active='Length';
        function captureUnits(){Object.keys(controls).forEach(k=>{let v=controls[k].value;if(k==='lengthPrecision'||k==='anglePrecision')v=Number(v);if(k==='clockwise')v=v==='true';units[k]=v;});}
        function render(){captureUnits();tabs.innerHTML='';content.innerHTML='';Object.keys(groups).forEach(g=>{const b=document.createElement('button');b.type='button';b.className='safar-tab'+(active===g?' active':'');b.textContent=g;b.onclick=()=>{active=g;render();};tabs.append(b);});
          groups[active].forEach(([key,label,opts])=>{const el=ui.select(units[key],opts);controls[key]=el;ui.field(content,label,el);});
          const note=document.createElement('div');note.className='safar-hint';note.style.gridColumn='1/-1';note.textContent=active==='Length'?'Length units control drawing-unit conventions and the default dimension display. Existing geometry coordinates are not rescaled by changing this setting.':'Angular settings control displayed angular values. Geometry remains stored in radians internally.';content.append(note);
        }
        ui.button('Cancel',false,ui.close);
        ui.button('Apply',true,()=>{captureUnits();settings.units=units;const st=Object.assign({},settings.styles[settings.currentStyle]);st.linearFormat=units.lengthType;st.precision=units.lengthPrecision;st.displayUnit=({Millimeters:'mm',Centimeters:'cm',Meters:'m',Inches:'inch',Feet:'ft','US Survey Feet':'ft',Unitless:st.displayUnit})[units.insertionScale]||st.displayUnit;st.angularFormat=units.angleType;st.angularPrecision=units.anglePrecision;settings.styles[settings.currentStyle]=st;save();markProjectDirty();ui.close();refreshAll();});
        render();
    }
    CAD.Dimension = {
        settings,

        getSettings: () => clone(settings),
        getLayerSettings: () => clone(settings.layers || {}),

        setSettings(projectSettings) {
            if (!projectSettings || typeof projectSettings !== 'object') {
                return false;
            }

            const restored = {
                currentStyle: projectSettings.currentStyle || defaults.currentStyle,
                styles: Object.assign(clone(defaults.styles), clone(projectSettings.styles || {})),
                layers: Object.assign(clone(defaults.layers), clone(projectSettings.layers || {})),
                currentLayer: projectSettings.currentLayer || '0',
                grid: Object.assign(clone(defaults.grid), clone(projectSettings.grid || {})),
                units: Object.assign(clone(defaults.units), clone(projectSettings.units || {}))
            };

            ['ISO-25', 'CIVIL-2.5'].forEach(name => {
                const st = restored.styles[name];
                if (!st) return;
                if (Number(st.arrowSize) === 2.5) st.arrowSize = 100;
                if (Number(st.textHeight) === 2.5) st.textHeight = 200;
                if (!st.textOrientation) st.textOrientation = 'Along dimension line';
            });
            Object.values(restored.styles).forEach(st => {
                if (st && !st.textOrientation) st.textOrientation = 'Along dimension line';
            });

            Object.keys(settings).forEach(key => delete settings[key]);
            Object.assign(settings, restored);

            save();
            applyLayerStates();
            refreshAll();

            return true;
        },

        currentStyle,
        getLayer,
        setActiveWorkPlane,
        getActiveWorkPlane: getActiveDimensionWorkPlane,
        saveSettings: save,
        getCurrentLayer:()=>settings.currentLayer||'0', getUnits:()=>clone(settings.units||defaults.units), applyLayerState, applyLayerStates,
        formatLinear, formatAngle, createLinear, createAngular, createRadial, createOrdinate, createCenterMark,
        add, openStyleManager, openLayerManager, openUnitsManager, refreshEntity, refreshAll, setTextOverride,
        setCurrentStyle(name){if(settings.styles[name]){settings.currentStyle=name;save();markProjectDirty();return true;}return false;},
        setLayer(name,props){settings.layers[name]=Object.assign({name,color:'#ffffff',lineweight:0.25,linetype:'Continuous',linetypeFactor:1,visible:true,frozen:false,locked:false,plot:true},props||{});save();markProjectDirty();applyLayerStates();},
        setCurrentLayer(name) {
            if (!settings.layers[name]) return false;

            settings.currentLayer = name;
            save();
            markProjectDirty();

            // Notify the CAD ribbon that the current layer has changed.
            notifyCurrentLayerChanged();

            return true;
        },
        getLastLinear(){return lastLinear;},
        setLastLinear(value){lastLinear=value?clone(value):null;}
    };
    let lastLinear=null;
    save();
    // Reconcile entities created before the layer manager was initialized.
    try { applyLayerStates(); } catch (_) {}

})(window);
