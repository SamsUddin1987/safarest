/**
 * SAFAR EDGE — CAD CLOSED-SHAPE MEASUREMENT TAKEOFF
 *
 * Closed native POLYLINE, RECTANGLE/SQUARE, and CIRCLE entities are grouped by layer and overall
 * length/width. The consolidated measurement table occupies columns A:M:
 * Sl No, Description, Nos, Nos (Factor), Length, Width, Height, Quantity, Unit, Remarks.
 *
 * Length, width and height are converted from CAD millimetres to the selected output unit.
 * 2D quantity = Nos × Factor × Length × Width (area).
 * 3D quantity uses the final closed-solid mesh volume when available; profile decomposition is a fallback.
 */
(function (global) {
    'use strict';

    const HEADERS = [
        'Sl No', 'Measurement Type', 'Member', 'Description', 'Grid Location', 'Nos', 'Nos (Factor)',
        'Length', 'Width', 'Height', 'Quantity', 'Unit', 'Remarks'
    ];
    const PRE_GRID_HEADERS = [
        'Sl No', 'Measurement Type', 'Member', 'Description', 'Nos', 'Nos (Factor)',
        'Length', 'Width', 'Height', 'Quantity', 'Unit', 'Remarks'
    ];
    const PREVIOUS_HEADERS = [
        'Sl No', 'Description', 'Nos', 'Nos (Factor)', 'Length', 'Width',
        'Height', 'Quantity', 'Unit', 'Remarks'
    ];
    const LEGACY_HEADERS = [
        'Sl No', 'Description', 'Nos', 'Length', 'Width',
        'Height', 'Quantity', 'Unit', 'Remarks'
    ];
    const AREA_UNITS = { mm: 'mm²', cm: 'cm²', m: 'm²', inch: 'in²', ft: 'ft²' };
    const VOLUME_UNITS = { mm: 'mm³', cm: 'cm³', m: 'm³', inch: 'in³', ft: 'ft³' };
    const UNIT_FACTORS = {
        mm: 1,
        cm: 10,
        m: 1000,
        inch: 25.4,
        ft: 304.8
    };

    let syncTimer = null;
    let isSyncing = false;
    let autoSyncRetryCount = 0;
    const MAX_AUTO_SYNC_RETRIES = 12;
    const AUTO_SYNC_RETRY_DELAY = 250;
    let hasWarnedAboutSheet = false;
    const AUTO_UPDATE_STORAGE_KEY = 'safaredge.cad.measurements.autoUpdate';
    const OUTPUT_UNIT_STORAGE_KEY = 'safaredge.cad.measurements.outputUnit';
    const MEASUREMENT_MROUND_KEY = 'safaredge.cad.measurements.measurementMroundMultiple';
    const QUANTITY_MROUND_KEY = 'safaredge.cad.measurements.quantityMroundMultiple';
    const LEGACY_MEASUREMENT_DECIMALS_KEY = 'safaredge.cad.measurements.measurementDecimals';
    const LEGACY_QUANTITY_DECIMALS_KEY = 'safaredge.cad.measurements.quantityDecimals';
    let autoUpdateEnabled = false;
    let settingsMenuEl = null;
    let outsideMenuHandler = null;

    function cellText(value) {
        if (value && typeof value === 'object') {
            if (value.v !== undefined && value.v !== null) return value.v;
            if (value.m !== undefined && value.m !== null) return value.m;
            return '';
        }
        return value === undefined || value === null ? '' : value;
    }

    function getCell(sheet, row, col) {
        if (!sheet) return '';
        const sparse = Array.isArray(sheet.celldata) ? sheet.celldata : [];
        const found = sparse.find(cell => Number(cell.r) === row && Number(cell.c) === col);
        if (found) return cellText(found.v);

        const data = Array.isArray(sheet.data) ? sheet.data : [];
        return cellText(data[row] && data[row][col]);
    }

    function hasSheetContent(sheet) {
        if (!sheet) return false;
        const sparse = Array.isArray(sheet.celldata) ? sheet.celldata : [];
        if (sparse.some(cell => cell && cell.v !== undefined && cell.v !== null && cellText(cell.v) !== '')) {
            return true;
        }
        const data = Array.isArray(sheet.data) ? sheet.data : [];
        return data.some(row => Array.isArray(row) && row.some(value => cellText(value) !== ''));
    }

    function matchesHeaders(sheet, headers) {
        return headers.every((heading, col) =>
            String(getCell(sheet, 0, col)).trim().toLowerCase() === heading.toLowerCase()
        );
    }

    function headerMatches(sheet) { return matchesHeaders(sheet, HEADERS); }
    function preGridHeaderMatches(sheet) { return matchesHeaders(sheet, PRE_GRID_HEADERS); }
    function previousHeaderMatches(sheet) { return matchesHeaders(sheet, PREVIOUS_HEADERS); }
    function legacyHeaderMatches(sheet) { return matchesHeaders(sheet, LEGACY_HEADERS); }

    function getWorkbookSheets() {
        if (!global.luckysheet || typeof global.luckysheet.getAllSheets !== 'function') {
            return [];
        }
        try {
            return global.luckysheet.getAllSheets() || [];
        } catch (_) {
            return [];
        }
    }

    // Luckysheet can expose worksheet configuration before its internal
    // two-dimensional cell grid is ready for setCellValue(). Check both the
    // workbook sheet data and the active grid before attempting any writes.
    function isSpreadsheetGridReady(targetSheet) {
        const luckysheet = global.luckysheet;
        if (!luckysheet ||
            typeof luckysheet.getAllSheets !== 'function' ||
            typeof luckysheet.getSheetData !== 'function' ||
            typeof luckysheet.setCellValue !== 'function') {
            return false;
        }

        try {
            const sheets = luckysheet.getAllSheets();
            if (!Array.isArray(sheets) || !sheets.length) return false;

            const activeSheet = typeof luckysheet.getSheet === 'function'
                ? luckysheet.getSheet()
                : null;
            const activeData = luckysheet.getSheetData();

            const isGrid = data =>
                Array.isArray(data) &&
                data.length > 0 &&
                Array.isArray(data[0]);

            if (!isGrid(activeData)) return false;
            if (activeSheet && !isGrid(activeSheet.data)) return false;

            if (targetSheet) {
                const order = sheetOrder(targetSheet, sheets);
                if (!Number.isInteger(order) || order < 0 || order >= sheets.length) {
                    return false;
                }
                if (!isGrid(targetSheet.data)) return false;
            }

            return true;
        } catch (_) {
            return false;
        }
    }

    function findMeasurementSheet() {
        const sheets = getWorkbookSheets();
        if (!sheets.length) return null;
        const dedicated = sheets.find(item => item && String(item.name || '').trim() === 'Concrete & Shuttering');
        if (dedicated) return dedicated;

        const matching = sheets.find(headerMatches);
        if (matching) return matching;
        const preGrid = sheets.find(preGridHeaderMatches);
        if (preGrid) return preGrid;
        const previous = sheets.find(previousHeaderMatches);
        if (previous) return previous;
        const legacy = sheets.find(legacyHeaderMatches);
        if (legacy) return legacy;

        // A blank worksheet can safely become the measurement worksheet.
        const blank = sheets.find(sheet => !hasSheetContent(sheet));
        if (blank) return blank;

        // Do not overwrite an existing worksheet with unrelated user data.
        if (!hasWarnedAboutSheet) {
            hasWarnedAboutSheet = true;
            console.warn(
                'SAFAR EDGE measurement takeoff: no blank worksheet or matching measurement header was found. ' +
                'The existing spreadsheet was left unchanged.'
            );
        }
        return null;
    }

    function sheetOrder(sheet, sheets) {
        if (sheet && sheet.order !== undefined && sheet.order !== null) {
            return Number(sheet.order);
        }
        return Math.max(0, sheets.indexOf(sheet));
    }

    function writeCell(order, row, col, value) {
        if (!global.luckysheet || typeof global.luckysheet.setCellValue !== 'function') {
            throw new Error('Luckysheet setCellValue API is unavailable.');
        }
        global.luckysheet.setCellValue(row, col, value, { order: order });
    }

    function ensureHeaders(sheet, order) {
        let changed = false;

        if (!headerMatches(sheet)) {
            if (preGridHeaderMatches(sheet) || previousHeaderMatches(sheet) || legacyHeaderMatches(sheet)) {
                HEADERS.forEach((heading, col) => writeCell(order, 0, col, heading));
                changed = true;
            } else if (!hasSheetContent(sheet)) {
                HEADERS.forEach((heading, col) => writeCell(order, 0, col, heading));
                changed = true;
            } else {
                return false;
            }
        }
        return changed;
    }

    function getEntityKind(object) {
        if (!object) return null;
        const data = object.userData || {};
        const type = String(data.type || '').toLowerCase();

        if (type === 'solid' || data.is3D === true) return 'solid';
        if (type === 'circle') return 'circle';
        if (['rect', 'rectangle', 'square'].includes(type)) return 'rectangle';

        if (type === 'polyline') {
            if (data.closed === true || data.isClosed === true || hasClosedGeometry(object)) {
                return 'polyline';
            }
        }

        // Support other native closed planar shapes when their entity metadata
        // explicitly identifies them as closed.
        if (data.closed === true || data.isClosed === true) {
            return type || 'closed-shape';
        }
        return null;
    }

    function hasClosedGeometry(object) {
        const data = object && object.userData ? object.userData : {};
        const points = Array.isArray(data.points) ? data.points : [];
        if (points.length > 2 && pointsAreClosed(points)) return true;

        const attribute = object && object.geometry && object.geometry.getAttribute
            ? object.geometry.getAttribute('position')
            : null;
        if (!attribute || attribute.count < 4) return false;

        const first = [attribute.getX(0), attribute.getY(0), attribute.getZ(0)];
        const lastIndex = attribute.count - 1;
        const last = [
            attribute.getX(lastIndex),
            attribute.getY(lastIndex),
            attribute.getZ(lastIndex)
        ];
        return Math.hypot(
            first[0] - last[0],
            first[1] - last[1],
            first[2] - last[2]
        ) <= 1e-7;
    }

    function pointsAreClosed(points) {
        if (!Array.isArray(points) || points.length < 3) return false;
        const first = points[0];
        const last = points[points.length - 1];
        if (!first || !last) return false;

        const coord = (point, key) => {
            if (point[key] !== undefined) return Number(point[key]) || 0;
            if (typeof point.getComponent === 'function') {
                const index = key === 'x' ? 0 : key === 'y' ? 1 : 2;
                return Number(point.getComponent(index)) || 0;
            }
            return 0;
        };

        return Math.hypot(
            coord(first, 'x') - coord(last, 'x'),
            coord(first, 'y') - coord(last, 'y'),
            coord(first, 'z') - coord(last, 'z')
        ) <= 1e-7;
    }

    function getBounds(object) {
        const geometry = object && object.geometry;
        const attribute = geometry && geometry.getAttribute
            ? geometry.getAttribute('position')
            : null;

        const dataPoints = object && object.userData && Array.isArray(object.userData.points)
            ? object.userData.points
            : null;

        if ((!attribute || attribute.count < 2) && (!dataPoints || dataPoints.length < 2)) {
            return null;
        }

        if (typeof object.updateMatrixWorld === 'function') {
            object.updateMatrixWorld(true);
        }

        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

        const vector = global.THREE && global.THREE.Vector3
            ? new global.THREE.Vector3()
            : null;

        const count = attribute && attribute.count >= 2
            ? attribute.count
            : dataPoints.length;

        for (let index = 0; index < count; index++) {
            let x, y, z;
            if (attribute && attribute.count >= 2) {
                x = attribute.getX(index);
                y = attribute.getY(index);
                z = attribute.getZ(index);
            } else {
                const point = dataPoints[index];
                x = Number(point.x) || 0;
                y = Number(point.y) || 0;
                z = Number(point.z) || 0;
            }

            if (vector && typeof object.localToWorld === 'function') {
                vector.set(x, y, z);
                object.localToWorld(vector);
                x = vector.x;
                y = vector.y;
                z = vector.z;
            }

            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
            minZ = Math.min(minZ, z);
            maxZ = Math.max(maxZ, z);
        }

        if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;

        const dx = Math.max(0, maxX - minX);
        const dy = Math.max(0, maxY - minY);
        return {
            length: Math.max(dx, dy),
            width: Math.min(dx, dy),
            height: Math.max(0, maxZ - minZ)
        };
    }

    function getCircleRadius(object) {
        const data = object && object.userData ? object.userData : {};
        let radius = Number(data.radius);
        if (Number.isFinite(radius) && radius > 0) return radius;

        const bounds = getBounds(object);
        if (bounds && bounds.length > 0) return bounds.length / 2;
        return 0;
    }

    function getCurrentDrawingUnit(context) {
        const state = context && context.getState ? context.getState() : {};
        const unit = state && state.units ? String(state.units).toLowerCase() : 'mm';
        return UNIT_FACTORS[unit] ? unit : 'mm';
    }

    function defaultOutputUnit(currentUnit) {
        if (currentUnit === 'mm' || currentUnit === 'cm' || currentUnit === 'm') return 'm';
        if (currentUnit === 'inch' || currentUnit === 'ft') return 'ft';
        return 'm';
    }

    function getOutputUnit(currentUnit) {
        try {
            const stored = String(global.localStorage.getItem(OUTPUT_UNIT_STORAGE_KEY) || '').toLowerCase();
            if (UNIT_FACTORS[stored]) return stored;
        } catch (_) {}
        return defaultOutputUnit(currentUnit || 'mm');
    }

    function setOutputUnit(unit) {
        const normalized = String(unit || '').toLowerCase();
        if (!UNIT_FACTORS[normalized]) return false;
        try { global.localStorage.setItem(OUTPUT_UNIT_STORAGE_KEY, normalized); } catch (_) {}
        return true;
    }

    function getMroundMultiple(key, defaultValue, legacyKey, legacyDefaultDecimals) {
        try {
            const stored = global.localStorage.getItem(key);
            if (stored !== null && stored !== '') {
                const value = Number(stored);
                if (Number.isFinite(value) && value > 0) return value;
            }

            // Migrate the previous whole-number decimal-place setting once.
            const legacy = legacyKey ? global.localStorage.getItem(legacyKey) : null;
            if (legacy !== null && legacy !== '') {
                const decimals = Number(legacy);
                if (Number.isInteger(decimals) && decimals >= 0 && decimals <= 12) {
                    const migrated = Math.pow(10, -decimals);
                    global.localStorage.setItem(key, String(migrated));
                    return migrated;
                }
            }
        } catch (_) {}
        return defaultValue;
    }

    function setMroundMultiple(key, value) {
        const multiple = Number(value);
        if (!Number.isFinite(multiple) || multiple <= 0) return false;
        try {
            global.localStorage.setItem(key, String(multiple));
        } catch (_) {}
        return true;
    }

    function decimalPlacesForMultiple(multiple) {
        const text = Number(multiple).toString().toLowerCase();
        if (text.includes('e-')) {
            const parts = text.split('e-');
            return Math.min(12, Number(parts[1]) || 0);
        }
        const fraction = text.split('.')[1] || '';
        return Math.min(12, fraction.length);
    }

    const ROUNDING_MODE_KEY = 'safaredge.cad.measurements.roundingMode';
    const NUMBER_FORMAT_KEY = 'safaredge.cad.measurements.numberFormat';
    const NUMBER_DECIMALS_KEY = 'safaredge.cad.measurements.numberDecimals';
    const CURRENCY_SYMBOL_KEY = 'safaredge.cad.measurements.currencySymbol';

    function readSetting(key, fallback) {
        try {
            const value = global.localStorage.getItem(key);
            return value === null || value === '' ? fallback : value;
        } catch (_) { return fallback; }
    }

    function getRoundingMode() {
        const mode = String(readSetting(ROUNDING_MODE_KEY, 'NONE')).toUpperCase();
        return ['NONE', 'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'MROUND', 'CEILING', 'FLOOR'].includes(mode)
            ? mode : 'NONE';
    }

    function setRoundingMode(mode) {
        const normalized = String(mode || 'NONE').toUpperCase();
        if (!['NONE', 'ROUND', 'ROUNDUP', 'ROUNDDOWN', 'MROUND', 'CEILING', 'FLOOR'].includes(normalized)) return false;
        try { global.localStorage.setItem(ROUNDING_MODE_KEY, normalized); } catch (_) {}
        return true;
    }

    // The increment is the rounding unit: 1 = whole units, 0.1 = one decimal,
    // 0.01 = two decimals, 0.001 = three decimals, etc.
    function mround(value, multiple) {
        const number = Number(value);
        const step = Number(multiple);
        if (!Number.isFinite(number) || !Number.isFinite(step) || step <= 0) return value;
        const mode = getRoundingMode();
        if (mode === 'NONE') return number;
        const scaled = number / step;
        const epsilon = Number.EPSILON * Math.max(1, Math.abs(scaled)) * 4;
        let units;
        switch (mode) {
            case 'ROUND':
            case 'MROUND': units = Math.round(scaled); break;
            case 'ROUNDUP': units = scaled < 0 ? Math.floor(scaled - epsilon) : Math.ceil(scaled - epsilon); break;
            case 'ROUNDDOWN': units = scaled < 0 ? Math.ceil(scaled + epsilon) : Math.floor(scaled + epsilon); break;
            case 'CEILING': units = Math.ceil(scaled - epsilon); break;
            case 'FLOOR': units = Math.floor(scaled + epsilon); break;
            default: return number;
        }
        const result = units * step;
        return Number(result.toPrecision(14));
    }

    function getNumberFormatSettings() {
        const format = String(readSetting(NUMBER_FORMAT_KEY, 'General'));
        const allowed = ['General', 'Number', 'Accounting', 'Currency', 'Scientific'];
        const decimalsRaw = Number(readSetting(NUMBER_DECIMALS_KEY, '2'));
        const decimals = Number.isInteger(decimalsRaw) ? Math.max(0, Math.min(8, decimalsRaw)) : 2;
        const symbol = String(readSetting(CURRENCY_SYMBOL_KEY, '₹'));
        return {
            format: allowed.includes(format) ? format : 'General',
            decimals,
            symbol: ['₹', '$', '€', '£', '¥'].includes(symbol) ? symbol : '₹'
        };
    }

    function getNumberFormatCode(settings) {
        const decimals = Math.max(0, Math.min(8, Number(settings.decimals) || 0));
        const places = decimals ? '.' + '0'.repeat(decimals) : '';
        const grouped = '#,##0' + places;
        switch (settings.format) {
            case 'Number': return grouped;
            case 'Accounting': return '_("' + settings.symbol + '"* #,##0' + places + '_);_("' + settings.symbol + '"* (#,##0' + places + ');_("' + settings.symbol + '"* "-"??_);_(@_)';
            case 'Currency': return '"' + settings.symbol + '"#,##0' + places + ';("' + settings.symbol + '"#,##0' + places + ');-';
            case 'Scientific': return '0' + (decimals ? '.' + '0'.repeat(decimals) : '') + 'E+00';
            case 'General':
            default: return 'General';
        }
    }

    function setReportNumberFormat(sheetRow, col, formatCode, order) {
        if (!global.luckysheet || typeof global.luckysheet.setCellFormat !== 'function') return;
        try {
            global.luckysheet.setCellFormat(
                sheetRow, col, 'ct', { fa: formatCode, t: 'n' }, { order: order }
            );
        } catch (error) {
            console.warn('SAFAR EDGE could not apply report number format.', error);
        }
    }

    function applyMeasurementNumberFormat(sheetRow, order) {
        const settings = getNumberFormatSettings();
        const formatCode = getNumberFormatCode(settings);
        // Nos and Nos (Factor) are always General. Dimensional and quantity
        // columns continue to follow the user's Measurement Settings.
        [5, 6].forEach(col => setReportNumberFormat(sheetRow, col, 'General', order));
        [7, 8, 9, 10].forEach(col => setReportNumberFormat(sheetRow, col, formatCode, order));
    }

    function applyTmtNumberFormat(sheetRow, order) {
        const settings = getNumberFormatSettings();
        const formatCode = getNumberFormatCode(settings);
        // Dia, user-specified C/C, Nos and Nos (Factor) are forced to General for TMT bars.
        [5, 6, 7, 8].forEach(col => setReportNumberFormat(sheetRow, col, 'General', order));
        // Bar length, coefficient and steel quantity follow the decimal/number
        // format selected in Measurement Settings.
        [9, 10, 11].forEach(col => setReportNumberFormat(sheetRow, col, formatCode, order));
    }

    function conversionDescription(currentUnit, outputUnit) {
        const outputFactor = UNIT_FACTORS[outputUnit] || 1000;
        // CAD model coordinates are stored in millimetres by cad-core.js.
        const linear = 1 / outputFactor;
        const area = linear * linear;
        const volume = area * linear;
        const sourceLabel = 'mm';
        const lengthLabel = outputUnit;
        const areaLabel = AREA_UNITS[outputUnit] || 'm²';
        const volumeLabel = VOLUME_UNITS[outputUnit] || 'm³';
        return {
            linear: `1 ${sourceLabel} = ${Number(linear.toPrecision(8))} ${lengthLabel}`,
            area: `1 mm² = ${Number(area.toPrecision(8))} ${areaLabel}`,
            volume: `1 mm³ = ${Number(volume.toPrecision(8))} ${volumeLabel}`,
            note: `Drawing unit setting: ${currentUnit}. CAD geometry is stored in mm; measurements are converted from mm to ${outputUnit}.`
        };
    }

    // Decompose a simple orthogonal profile into non-overlapping rectangles.
    // The polygon is first rotated into its own dominant edge frame, so an
    // L/U profile remains measurable even when it was drawn at an angle.
    // Diagonal/curved/non-orthogonal outlines deliberately return null rather
    // than being approximated by their bounding box.
    function decomposeOrthogonalProfile(boundary) {
        if (!Array.isArray(boundary) || boundary.length < 4) return null;
        const raw = boundary.map(point => ({
            x: Number(point && point.x),
            y: Number(point && point.y)
        }));
        if (raw.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return null;

        const points = [];
        raw.forEach(point => {
            const previous = points[points.length - 1];
            if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) > 1e-8) {
                points.push(point);
            }
        });
        if (points.length > 2 && Math.hypot(
            points[0].x - points[points.length - 1].x,
            points[0].y - points[points.length - 1].y
        ) <= 1e-8) points.pop();
        if (points.length < 4) return null;

        // Establish an in-plane axis from the first non-zero boundary edge.
        let axis = null;
        for (let i = 0; i < points.length; i++) {
            const a = points[i], b = points[(i + 1) % points.length];
            const dx = b.x - a.x, dy = b.y - a.y;
            const length = Math.hypot(dx, dy);
            if (length > 1e-8) { axis = { x: dx / length, y: dy / length }; break; }
        }
        if (!axis) return null;
        const perpendicular = { x: -axis.y, y: axis.x };
        const origin = points[0];
        let local = points.map(point => {
            const dx = point.x - origin.x, dy = point.y - origin.y;
            return {
                x: dx * axis.x + dy * axis.y,
                y: dx * perpendicular.x + dy * perpendicular.y
            };
        });

        const span = Math.max(
            Math.max(...local.map(point => point.x)) - Math.min(...local.map(point => point.x)),
            Math.max(...local.map(point => point.y)) - Math.min(...local.map(point => point.y)),
            1
        );
        const tolerance = span * 1e-7 + 1e-8;

        // Remove collinear intermediate points, including sampled straight
        // edges from the stored Shape boundary.
        let changed = true;
        while (changed && local.length > 4) {
            changed = false;
            for (let i = 0; i < local.length; i++) {
                const a = local[(i + local.length - 1) % local.length];
                const b = local[i];
                const c = local[(i + 1) % local.length];
                const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
                if (Math.abs(cross) <= tolerance * span) {
                    local.splice(i, 1);
                    changed = true;
                    break;
                }
            }
        }
        if (local.length < 4) return null;

        // Require every edge to be parallel to one of the two profile axes.
        for (let i = 0; i < local.length; i++) {
            const a = local[i], b = local[(i + 1) % local.length];
            const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
            if (!((dx <= tolerance && dy > tolerance) || (dy <= tolerance && dx > tolerance))) {
                return null;
            }
        }

        const polygonArea = Math.abs(local.reduce((sum, point, index) => {
            const next = local[(index + 1) % local.length];
            return sum + point.x * next.y - next.x * point.y;
        }, 0)) / 2;
        if (!(polygonArea > tolerance * tolerance)) return null;

        const yValues = local.map(point => point.y).sort((a, b) => a - b);
        const levels = [];
        yValues.forEach(value => {
            if (!levels.length || Math.abs(value - levels[levels.length - 1]) > tolerance) levels.push(value);
        });
        if (levels.length < 2) return null;

        const active = new Map();
        const rectangles = [];
        for (let band = 0; band < levels.length - 1; band++) {
            const y0 = levels[band], y1 = levels[band + 1];
            if (y1 - y0 <= tolerance) continue;
            const middle = (y0 + y1) / 2;
            const intersections = [];
            for (let i = 0; i < local.length; i++) {
                const a = local[i], b = local[(i + 1) % local.length];
                // Orthogonal validation above means only vertical edges cross
                // the interior of a horizontal scan band.
                if (Math.abs(a.x - b.x) <= tolerance &&
                    middle > Math.min(a.y, b.y) - tolerance &&
                    middle < Math.max(a.y, b.y) + tolerance) intersections.push(a.x);
            }
            intersections.sort((a, b) => a - b);
            if (!intersections.length || intersections.length % 2 !== 0) return null;
            const current = new Map();
            for (let i = 0; i < intersections.length; i += 2) {
                const x0 = intersections[i], x1 = intersections[i + 1];
                if (x1 - x0 <= tolerance) continue;
                const key = `${Math.round(x0 / tolerance)}:${Math.round(x1 / tolerance)}`;
                const previous = active.get(key);
                current.set(key, previous && Math.abs(previous.y1 - y0) <= tolerance
                    ? { x0: previous.x0, x1: previous.x1, y0: previous.y0, y1 }
                    : { x0, x1, y0, y1 });
            }
            active.forEach((rectangle, key) => {
                if (!current.has(key)) rectangles.push(rectangle);
            });
            active.clear();
            current.forEach((rectangle, key) => active.set(key, rectangle));
        }
        active.forEach(rectangle => rectangles.push(rectangle));

        const rectangleArea = rectangles.reduce((sum, rectangle) =>
            sum + (rectangle.x1 - rectangle.x0) * (rectangle.y1 - rectangle.y0), 0);
        if (!rectangles.length || Math.abs(rectangleArea - polygonArea) > Math.max(polygonArea * 1e-6, tolerance * span * 4)) {
            return null;
        }

        // Stable order: largest area first, then lower-left position.
        rectangles.sort((a, b) => {
            const areaDifference = ((b.x1 - b.x0) * (b.y1 - b.y0)) -
                ((a.x1 - a.x0) * (a.y1 - a.y0));
            return Math.abs(areaDifference) > tolerance * tolerance
                ? areaDifference
                : (a.y0 - b.y0) || (a.x0 - b.x0);
        });
        return rectangles.map(rectangle => ({
            length: Math.max(rectangle.x1 - rectangle.x0, rectangle.y1 - rectangle.y0),
            width: Math.min(rectangle.x1 - rectangle.x0, rectangle.y1 - rectangle.y0),
            area: (rectangle.x1 - rectangle.x0) * (rectangle.y1 - rectangle.y0)
        }));
    }

    function xyzOf(point) {
        if (Array.isArray(point)) return { x: Number(point[0]) || 0, y: Number(point[1]) || 0, z: Number(point[2]) || 0 };
        return { x: Number(point && point.x) || 0, y: Number(point && point.y) || 0, z: Number(point && point.z) || 0 };
    }

    function geometrySolidVolume(object) {
        const geometry = object && object.geometry;
        const attribute = geometry && geometry.getAttribute && geometry.getAttribute('position');
        if (!attribute || attribute.count < 4) return 0;
        const positions = [];
        for (let i = 0; i < attribute.count; i++) {
            positions.push(attribute.getX(i), attribute.getY(i), attribute.getZ(i));
        }
        const indexAttribute = geometry.index;
        const indices = indexAttribute && indexAttribute.count
            ? Array.from({ length: indexAttribute.count }, (_, i) => indexAttribute.getX(i))
            : null;
        const volume = triangleMeshVolume(positions, indices);
        const scale = object.scale || { x: 1, y: 1, z: 1 };
        return volume * Math.abs(Number(scale.x) || 1) * Math.abs(Number(scale.y) || 1) * Math.abs(Number(scale.z) || 1);
    }

    function triangleMeshVolume(position, index) {
        if (!Array.isArray(position) || position.length < 9) return 0;
        const triCount = index && index.length ? Math.floor(index.length / 3) : Math.floor(position.length / 9);
        let signed = 0;
        const point = i => ({ x: Number(position[i * 3]), y: Number(position[i * 3 + 1]), z: Number(position[i * 3 + 2]) });
        for (let t = 0; t < triCount; t++) {
            const ia = index && index.length ? Number(index[t * 3]) : t * 3;
            const ib = index && index.length ? Number(index[t * 3 + 1]) : t * 3 + 1;
            const ic = index && index.length ? Number(index[t * 3 + 2]) : t * 3 + 2;
            if (![ia, ib, ic].every(Number.isInteger) || Math.max(ia, ib, ic) * 3 + 2 >= position.length) continue;
            const a = point(ia), b = point(ib), c = point(ic);
            signed += (a.x * (b.y * c.z - b.z * c.y) + a.y * (b.z * c.x - b.x * c.z) + a.z * (b.x * c.y - b.y * c.x)) / 6;
        }
        return Math.abs(signed);
    }

    function snapshotBounds(snapshot) {
        const values = snapshot && snapshot.position;
        if (!Array.isArray(values) || values.length < 9) return null;
        let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
        for (let i=0;i+2<values.length;i+=3) {
            const x=Number(values[i]), y=Number(values[i+1]), z=Number(values[i+2]);
            if (![x,y,z].every(Number.isFinite)) return null;
            minX=Math.min(minX,x); maxX=Math.max(maxX,x); minY=Math.min(minY,y); maxY=Math.max(maxY,y); minZ=Math.min(minZ,z); maxZ=Math.max(maxZ,z);
        }
        return { dx:maxX-minX, dy:maxY-minY, dz:maxZ-minZ };
    }

    function cutoutProfileDimensions(feature) {
        const data = feature && feature.profileData || {};
        const type = String(feature && feature.profileType || data.type || '').toUpperCase();
        let a=0,b=0;
        if (type === 'CIRCLE') {
            // Match regular circular takeoff: radius is recorded in Length/Width,
            // and the circular area multiplier is recorded in Nos (Factor).
            a=b=Number(data.radius);
        } else {
            let points=Array.isArray(data.points)?data.points.map(xyzOf):[];
            if (points.length>1 && Math.hypot(points[0].x-points[points.length-1].x,points[0].y-points[points.length-1].y,points[0].z-points[points.length-1].z)<1e-6) points.pop();
            const wp=feature.workPlane||{}; const u=xyzOf(wp.u),v=xyzOf(wp.v);
            const ul=Math.hypot(u.x,u.y,u.z),vl=Math.hypot(v.x,v.y,v.z);
            if(points.length>=3 && ul>1e-8 && vl>1e-8){
                const un={x:u.x/ul,y:u.y/ul,z:u.z/ul},vn={x:v.x/vl,y:v.y/vl,z:v.z/vl};
                const pu=points.map(q=>q.x*un.x+q.y*un.y+q.z*un.z),pv=points.map(q=>q.x*vn.x+q.y*vn.y+q.z*vn.z);
                a=Math.max(...pu)-Math.min(...pu); b=Math.max(...pv)-Math.min(...pv);
            } else if(points.length>=3){
                const spans=[['x'],['y'],['z']].map(k=>{const vals=points.map(q=>q[k[0]]);return Math.max(...vals)-Math.min(...vals)}).sort((x,y)=>y-x);
                a=spans[0];b=spans[1];
            }
            if(type==='ARC' || type==='ARC_SLOT'){
                const slot=Number(feature.slotWidth||feature.parameters&&feature.parameters.slotWidth||data.cutoutSlotWidth);
                if(slot>0 && b>0)b=slot;
            }
        }
        const depth=Number(feature && (feature.result&&feature.result.depth || feature.depth || feature.parameters&&feature.parameters.depth));
        if(![a,b,depth].every(Number.isFinite)||a<=1e-8||b<=1e-8||depth<=1e-8)return null;
        return {length:Math.max(a,b),width:Math.min(a,b),height:depth};
    }

    function factorForVolume(volume,length,width,height){
        const box=length*width*height;
        if(!Number.isFinite(box)||box<=1e-12)return 1;
        const factor=volume/box;
        return Math.abs(factor-1)<1e-8?'':factor;
    }

    function buildMeasurementRows(objects, measurementMultiple, quantityMultiple, currentUnit, outputUnit) {
        const measurementStep = Number(measurementMultiple);
        const quantityStep = Number(quantityMultiple);
        if (!Number.isFinite(measurementStep) || measurementStep <= 0 || !Number.isFinite(quantityStep) || quantityStep <= 0) {
            throw new Error('MROUND multiples must be positive numbers.');
        }
        const targetUnit = UNIT_FACTORS[outputUnit] ? outputUnit : defaultOutputUnit(currentUnit || 'mm');
        const mmPerOutputUnit = UNIT_FACTORS[targetUnit] || 1000;
        const mmToOutput = 1 / mmPerOutputUnit;
        const groups = new Map();

        // CAD measurements are entity-based, not edge/vertex-based. A closed
        // POLYLINE is one entity regardless of how many segments it contains.
        // Ignore repeated references and separately-listed child primitives
        // when their owning parent entity is also present in the CAD registry.
        const sourceObjects = Array.isArray(objects) ? objects : [];
        const cutoutObjects = new Set(sourceObjects.filter(object => object && object.userData &&
            object.userData.booleanOperation === 'cutout' && object.userData.cutoutSourceSnapshot &&
            Array.isArray(object.userData.cutoutFeatures) && object.userData.cutoutFeatures.length));
        const registeredObjects = new Set(sourceObjects.filter(Boolean));
        const seenObjects = new Set();

        sourceObjects.forEach(object => {
            try {
                if (!object || seenObjects.has(object)) return;
                seenObjects.add(object);
                const directLayer = String(object.userData && object.userData.layer || '');
                if (directLayer && !getLayerMeasurementEnabled(directLayer)) return;
                if (cutoutObjects.has(object)) return; // emitted with sequential negative deductions below

                let owner = object.parent;
                while (owner) {
                    if (registeredObjects.has(owner)) return;
                    owner = owner.parent;
                }

                const kind = getEntityKind(object);
                if (!kind) return;
                const bounds = getBounds(object);
                if (!bounds || bounds.length <= 1e-9 || bounds.width <= 1e-9) return;

                let length, width, height = 0, nosFactor = 1;
                const isSolid = kind === 'solid';
                const data = object.userData || {};
                const isCylinder = isSolid && String(data.profileType || '').toLowerCase() === 'circle';
                const layer = String(data.layer || '0');
                const objectKey = String(object.uuid || object.id || object.name || '');

                // For closed solids, use the triangulated final mesh volume first.
                // This captures Boolean openings/cutouts already present in the
                // resulting solid and avoids using the overall bounding rectangle
                // as a volume estimate. Profile decomposition remains a fallback.
                if (isSolid && data.closed === true) {
                    const meshVolumeMm3 = geometrySolidVolume(object);
                    if (Number.isFinite(meshVolumeMm3) && meshVolumeMm3 > 1e-6) {
                        length = mround(bounds.length * mmToOutput, measurementStep);
                        width = mround(bounds.width * mmToOutput, measurementStep);
                        height = mround(bounds.height * mmToOutput, measurementStep);
                        const exactVolume = meshVolumeMm3 / Math.pow(mmPerOutputUnit, 3);
                        nosFactor = factorForVolume(exactVolume, length, width, height);
                        const key = ['solid-mesh', objectKey].join('|');
                        groups.set(key, {
                            kind: 'solid', objectKey, description: layer, nos: 1,
                            nosFactor, length, width, height,
                            exactQuantity: mround(exactVolume, quantityStep)
                        });
                        return;
                    }
                }

                if (isSolid && !isCylinder && data.measurementProfile &&
                    Array.isArray(data.measurementProfile.boundary2D)) {
                    const portions = decomposeOrthogonalProfile(data.measurementProfile.boundary2D);
                    const rawHeight = Number(data.height) || bounds.height;
                    if (portions && Number.isFinite(rawHeight) && rawHeight > 1e-9) {
                        const portionHeight = mround(rawHeight * mmToOutput, measurementStep);
                        portions.forEach((portion, portionIndex) => {
                            const portionLength = mround(portion.length * mmToOutput, measurementStep);
                            const portionWidth = mround(portion.width * mmToOutput, measurementStep);
                            const portionDescription = portions.length > 1
                                ? `${layer} — Portion ${portionIndex + 1}`
                                : layer;
                            const key = ['solid-portion', objectKey, portionIndex].join('|');
                            if (!groups.has(key)) groups.set(key, {
                                kind: 'solid', objectKey, description: portionDescription, nos: 0,
                                nosFactor: 1, length: portionLength, width: portionWidth,
                                height: portionHeight
                            });
                            groups.get(key).nos += 1;
                        });
                        return;
                    }
                }

                if (isCylinder) {
                    // Cylinder: use the original circle radius, never its diameter.
                    const radiusMm = Number(data.radius);
                    const rawHeight = Number(data.height) || bounds.height;
                    if (!Number.isFinite(radiusMm) || radiusMm <= 1e-9 ||
                        !Number.isFinite(rawHeight) || rawHeight <= 1e-9) return;

                    length = mround(radiusMm * mmToOutput, measurementStep);
                    width = length;
                    height = mround(rawHeight * mmToOutput, measurementStep);
                    nosFactor = 3.142;
                } else if (kind === 'circle') {
                    // 2D circle: radius in Length and Width; area in Quantity.
                    const radiusMm = getCircleRadius(object);
                    if (!Number.isFinite(radiusMm) || radiusMm <= 1e-9) return;
                    length = mround(radiusMm * mmToOutput, measurementStep);
                    width = length;
                    nosFactor = 3.142;
                } else {
                    // Rectangles, closed polylines and non-circular solids.
                    length = mround(bounds.length * mmToOutput, measurementStep);
                    width = mround(bounds.width * mmToOutput, measurementStep);

                    if (isSolid) {
                        const rawHeight = Number(data.height) || bounds.height;
                        if (!Number.isFinite(rawHeight) || rawHeight <= 1e-9) return;
                        height = mround(rawHeight * mmToOutput, measurementStep);
                        nosFactor = Number(data.baseAreaFactor) || 1;
                    }
                }

                const key = [kind, objectKey || layer, layer, nosFactor, length, width, height].join('|');
                if (!groups.has(key)) groups.set(key, {
                    kind, objectKey, description: layer, nos: 0, nosFactor, length, width, height
                });
                groups.get(key).nos += 1;
            } catch (error) {
                console.debug('SAFAR EDGE measurement skipped an unsupported entity.', error);
            }
        });

        const rows = Array.from(groups.values()).map(group => {
            const isSolid = group.kind === 'solid';
            return {
                slNo: 0, description: group.description, nos: group.nos,
                nosFactor: Math.abs(Number(group.nosFactor) - 1) < 1e-10 ? '' : group.nosFactor,
                length: group.length, width: group.width, height: isSolid ? group.height : '',
                quantity: group.exactQuantity != null ? group.exactQuantity : mround(group.nos * group.nosFactor * group.length * group.width * (isSolid ? group.height : 1), quantityStep),
                objectKey: group.objectKey || '',
                unit: isSolid ? (VOLUME_UNITS[targetUnit] || 'm³') : (AREA_UNITS[targetUnit] || 'm²'), remarks: ''
            };
        });

        // CUTOUT: restore the original source object's normal measurement rows from
        // its preserved userData snapshot. Do not replace an orthogonal multi-portion
        // profile with one overall bounding-box row, and never derive Nos(Factor)
        // from a Boolean-volume / dimension ratio.
        if (cutoutObjects.size) {
            const normalRows = rows.slice();
            const restoredRows = [];
            const deductionRows = [];
            cutoutObjects.forEach(object => {
                const data = object.userData || {};
                const snapshot = data.cutoutSourceSnapshot;
                const sourceData = snapshot && snapshot.sourceUserData || {};
                const layer = String(sourceData.layer || data.layer || '0');
                const profile = sourceData.measurementProfile;
                const rawHeight = Number(sourceData.height) || Number(data.height) || 0;
                const sourcePortions = profile && Array.isArray(profile.boundary2D)
                    ? decomposeOrthogonalProfile(profile.boundary2D) : null;

                // Use the same profile decomposition as an uncut solid. This preserves
                // every original L/U portion and its normal measurement settings.
                if (sourcePortions && sourcePortions.length && rawHeight > 1e-9) {
                    const portionHeight = mround(rawHeight * mmToOutput, measurementStep);
                    sourcePortions.forEach((portion, index) => {
                        const length = mround(portion.length * mmToOutput, measurementStep);
                        const width = mround(portion.width * mmToOutput, measurementStep);
                        const description = sourcePortions.length > 1
                            ? `${layer} — Portion ${index + 1}` : layer;
                        restoredRows.push({
                            slNo: 0, objectKey: String(object.uuid || ''), description, nos: 1, nosFactor: '',
                            length, width, height: portionHeight,
                            quantity: mround(length * width * portionHeight, quantityStep),
                            unit: VOLUME_UNITS[targetUnit] || 'm³',
                        });
                    });
                } else {
                    // If the source profile metadata is absent, preserve the existing
                    // non-cutout rows and warn rather than inventing one aggregate row.
                    console.warn('SAFAR EDGE: CUTOUT source profile is unavailable; original portions were not reconstructed.', object.uuid);
                }

                const features = (data.cutoutFeatures || []).filter(feature =>
                    feature && feature.status === 'APPLIED'
                ).slice().sort((a, b) =>
                    String(a.appliedAt || a.createdAt || '').localeCompare(String(b.appliedAt || b.createdAt || ''))
                );
                let previousVolume = Number(snapshot && snapshot.sourceVolume) ||
                    triangleMeshVolume(snapshot && snapshot.position, snapshot && snapshot.index);
                if (!(previousVolume > 1e-9)) {
                    console.warn('SAFAR EDGE: CUTOUT source volume unavailable; deductions skipped.', object.uuid);
                    return;
                }

                features.forEach(feature => {
                    const resultVolume = Number(feature.resultVolume != null
                        ? feature.resultVolume : feature.result && feature.result.volume);
                    if (!Number.isFinite(resultVolume) || resultVolume < 0 ||
                        resultVolume > previousVolume + Math.max(1e-6, previousVolume * 1e-8)) {
                        console.warn('SAFAR EDGE: invalid sequential CUTOUT volume.', feature.id);
                        return;
                    }
                    const delta = Math.max(0, previousVolume - resultVolume);
                    previousVolume = resultVolume;
                    if (delta <= 1e-8) return;

                    const dims = cutoutProfileDimensions(feature);
                    if (!dims) {
                        console.warn('SAFAR EDGE: cutout profile dimensions unavailable; deduction row skipped.', feature.id);
                        return;
                    }
                    const profileData = feature.profileData || {};
                    const type = String(feature.profileType || profileData.type || '').toUpperCase();
                    const isCircle = type === 'CIRCLE';
                    const isRect = type === 'RECTANGLE' || type === 'RECT' || type === 'SQUARE';

                    // Use the original host solid's decomposed wall thickness, not
                    // OCCT's intentionally over-lengthened THROUGH cutter depth.
                    // The cutter depth is used only to choose the closest matching
                    // host thickness when the source has walls of different sizes.
                    const appliedDepthMm = Number(
                        feature.result && feature.result.depth ||
                        feature.depth ||
                        feature.parameters && feature.parameters.depth
                    );
                    const hostThicknesses = (sourcePortions || [])
                        .map(portion => Number(portion.width))
                        .filter(value => Number.isFinite(value) && value > 1e-8);
                    let hostThicknessMm = 0;
                    if (hostThicknesses.length) {
                        hostThicknessMm = Number.isFinite(appliedDepthMm) && appliedDepthMm > 1e-8
                            ? hostThicknesses.reduce((best, value) =>
                                Math.abs(value - appliedDepthMm) < Math.abs(best - appliedDepthMm) ? value : best,
                                hostThicknesses[0])
                            : hostThicknesses[0];
                    }
                    if (!(hostThicknessMm > 1e-8)) hostThicknessMm = appliedDepthMm;

                    let dlMm, dwMm, dhMm, factor;
                    if (isCircle) {
                        const radius = Number(profileData.radius);
                        if (!(radius > 1e-8) || !(hostThicknessMm > 1e-8)) {
                            console.warn('SAFAR EDGE: circular cutout radius or host thickness unavailable.', feature.id);
                            return;
                        }
                        dlMm = radius;
                        dwMm = radius;
                        dhMm = hostThicknessMm;
                        factor = 3.142; // same convention as regular circular measurements
                    } else if (isRect) {
                        const profileLength = Number(profileData.rectangleWidth) || dims.length;
                        const profileHeight = Number(profileData.rectangleHeight) || dims.width;
                        if (!(hostThicknessMm > 1e-8)) {
                            console.warn('SAFAR EDGE: rectangular cutout host thickness unavailable.', feature.id);
                            return;
                        }
                        dlMm = Math.max(profileLength, profileHeight);
                        dwMm = hostThicknessMm;
                        dhMm = Math.min(profileLength, profileHeight);
                        factor = 1;
                    } else {
                        // For non-rectangular profiles, retain the measured profile
                        // extents and the source host thickness when available.
                        dlMm = dims.length;
                        dwMm = hostThicknessMm > 1e-8 ? hostThicknessMm : dims.width;
                        dhMm = dims.width;
                        factor = 1;
                    }

                    const dl = mround(dlMm * mmToOutput, measurementStep);
                    const dw = mround(dwMm * mmToOutput, measurementStep);
                    const dh = mround(dhMm * mmToOutput, measurementStep);
                    // Keep the row mathematically consistent with its displayed
                    // dimensions and the same Nos(Factor) convention as normal rows.
                    const deduction = factor * dl * dw * dh;
                    const deductionQuantity = mround(-deduction, quantityStep);
                    const booleanDeduction = delta / Math.pow(mmPerOutputUnit, 3);
                    if (Math.abs(Math.abs(booleanDeduction) - deduction) >
                        Math.max(quantityStep * 2, deduction * 0.01)) {
                        console.warn('SAFAR EDGE: Boolean cutout volume differs from dimension-based takeoff.', {
                            featureId: feature.id, booleanDeduction, dimensionDeduction: deduction,
                            hostThicknessMm, appliedDepthMm
                        });
                    }
                    deductionRows.push({
                        slNo: 0,
                        objectKey: String(object.uuid || ''),
                        description: layer + ' — Deduct opening',
                        nos: 1,
                        nosFactor: Math.abs(factor - 1) < 1e-10 ? '' : factor,
                        length: dl,
                        width: dw,
                        height: dh,
                        quantity: deductionQuantity,
                        unit: VOLUME_UNITS[targetUnit] || 'm³',
                    });
                });
            });

            // Keep all untouched CAD rows. Reinsert the original portions of cut
            // solids, then their measured deductions. Portion-to-wall association
            // requires a spatial intersection test; do not guess a wall assignment.
            rows.length = 0;
            rows.push(...normalRows, ...restoredRows, ...deductionRows);
        }
        // FINAL COMMON NORMALISATION: run the exact same configured rounding
        // method/increments over every output row, including restored original
        // portions and Boolean cutout deductions. This is deliberately centralised
        // so a future row-generation branch cannot bypass the measurement settings.

        // COMMON FINAL ROUNDING FOR ALL MEASUREMENT ROWS
        // Applies equally to regular solid portions and cutout deductions.
        rows.forEach((row, index) => {
            row.slNo = index + 1;

            // Measurement dimensions use the same configured increment.
            ['length', 'width', 'height', 'nosFactor'].forEach(key => {
                if (row[key] === '' || row[key] == null) return;

                const value = Number(row[key]);
                if (!Number.isFinite(value)) return;

                const rounded = mround(value, measurementStep);
                row[key] = Number(Number(rounded).toPrecision(14));
            });

            // Quantity uses the configured quantity increment for every row.
            if (row.quantity !== '' && row.quantity != null) {
                const quantity = Number(row.quantity);

                if (Number.isFinite(quantity)) {
                    const roundedQuantity = mround(quantity, quantityStep);
                    row.quantity = Number(Number(roundedQuantity).toPrecision(14));
                }
            }

            // Nos is a count, not a measurement. Preserve its original value.
            if (row.nos !== '' && row.nos != null) {
                row.nos = Number(row.nos);
            }

            // Hide Nos (Factor) when it equals exactly 1.
            if (Number.isFinite(Number(row.nosFactor)) &&
                Math.abs(Number(row.nosFactor) - 1) < 1e-10) {
                row.nosFactor = '';
            }

            // Avoid displaying negative zero.
            if (Number(row.quantity) === 0) {
                row.quantity = 0;
            }
        });
        return rows;
    }

    function readExistingRows(sheet) {
        const isLegacy = legacyHeaderMatches(sheet);
        const sparse = Array.isArray(sheet.celldata) ? sheet.celldata : [];
        const sparseMax = sparse.reduce((max, cell) => {
            if (!cell || Number(cell.c) > 12) return max;
            return Math.max(max, Number(cell.r) || 0);
        }, 0);
        const dense = Array.isArray(sheet.data) ? sheet.data : [];
        let denseMax = 0;
        dense.forEach((row, rowIndex) => {
            if (Array.isArray(row) && row.slice(0, 13).some(value => cellText(value) !== '')) {
                denseMax = Math.max(denseMax, rowIndex);
            }
        });
        const maxRow = Math.max(sparseMax, denseMax);
        const preserved = new Map();
        for (let row = 1; row <= maxRow; row++) {
            const oldSimple = isLegacy || previousHeaderMatches(sheet);
            const hasGridColumn = headerMatches(sheet);
            const descriptionCol = oldSimple ? 1 : 3;
            const lengthCol = isLegacy ? 3 : (previousHeaderMatches(sheet) ? 4 : (hasGridColumn ? 7 : 6));
            const widthCol = isLegacy ? 4 : (previousHeaderMatches(sheet) ? 5 : (hasGridColumn ? 8 : 7));
            const unitCol = isLegacy ? 7 : (previousHeaderMatches(sheet) ? 8 : (hasGridColumn ? 11 : 10));
            const description = String(getCell(sheet, row, descriptionCol) || '').trim();
            const length = Number(getCell(sheet, row, lengthCol));
            const width = Number(getCell(sheet, row, widthCol));
            if (!description || !Number.isFinite(length) || !Number.isFinite(width)) continue;
            const key = [description, length, width].join('|');
            preserved.set(key, { unit: getCell(sheet, row, unitCol) || '' });
        }
        return { maxRow, preserved, isLegacy };
    }

    function ensureMeasurementSheetForManualSync() {
        const sheets = getWorkbookSheets();
        const dedicated = sheets.find(item => item && String(item.name || '').trim() === 'Concrete & Shuttering');
        if (dedicated) return { ok: true, sheet: dedicated, created: false };
        if (!sheets.length) {
            return { ok: false, message: 'The spreadsheet is not ready yet. Open the Spreadsheet tab, wait for it to load, and try again.' };
        }

        // Always prefer a worksheet already carrying the exact measurement headings.
        let sheet = sheets.find(headerMatches);
        if (sheet) return { ok: true, sheet: sheet, created: false };
        // Migrate the previous nine-column measurement layout in place.
        sheet = sheets.find(legacyHeaderMatches);
        if (sheet) return { ok: true, sheet: sheet, created: false };

        // Prefer an existing CAD Measurements tab, then an empty tab. The
        // selected tab is renamed consistently so the workbook has one clear
        // destination for all generated measurement rows.
        sheet = sheets.find(item => item && item.name === 'CAD Measurements');
        if (!sheet) sheet = sheets.find(item => !hasSheetContent(item));
        if (sheet) {
            const order = sheetOrder(sheet, sheets);
            if (sheet.name !== 'CAD Measurements' && typeof global.luckysheet.setSheetName === 'function') {
                try { global.luckysheet.setSheetName('CAD Measurements', { order: order }); } catch (_) {}
            }
            return { ok: true, sheet: sheet, created: false };
        }

        // Do not overwrite unrelated worksheet data. Create a dedicated takeoff sheet.
        if (typeof global.luckysheet.setSheetAdd !== 'function') {
            return {
                ok: false,
                message: 'No blank measurement worksheet is available. Please add a blank worksheet, then click UPDATE MEASUREMENTS again.'
            };
        }

        const before = sheets.slice();
        try {
            global.luckysheet.setSheetAdd({ name: 'CAD Measurements' });
        } catch (error) {
            return { ok: false, message: 'Unable to create the measurement worksheet: ' + error.message };
        }

        const refreshedSheets = getWorkbookSheets();
        sheet = refreshedSheets.find(item => item && item.name === 'CAD Measurements' && !hasSheetContent(item)) ||
            refreshedSheets.find(item => !before.includes(item) && !hasSheetContent(item)) ||
            refreshedSheets.find(item => !hasSheetContent(item));

        if (!sheet) {
            return {
                ok: false,
                message: 'Luckysheet did not return the new worksheet. Please add a blank worksheet manually and retry.'
            };
        }

        const order = sheetOrder(sheet, refreshedSheets);
        try {
            if (typeof global.luckysheet.setSheetName === 'function') {
                global.luckysheet.setSheetName('CAD Measurements', { order: order });
            }
        } catch (_) {}

        return { ok: true, sheet: sheet, created: true };
    }

    function ensureStandbySheet() {
        const luckysheet = global.luckysheet;
        if (!luckysheet || typeof luckysheet.getAllSheets !== 'function') {
            return { ok: false, message: 'Spreadsheet is not ready; Standby worksheet could not be checked.' };
        }
        let sheets = getWorkbookSheets();
        let standby = sheets.find(item => item && item.name === 'Standby');
        if (!standby) {
            if (typeof luckysheet.setSheetAdd !== 'function') {
                return { ok: false, message: 'Luckysheet cannot create the blank Standby worksheet.' };
            }
            try { luckysheet.setSheetAdd({ name: 'Standby' }); }
            catch (error) { return { ok: false, message: 'Unable to create Standby worksheet: ' + error.message }; }
            sheets = getWorkbookSheets();
            standby = sheets.find(item => item && item.name === 'Standby') ||
                sheets.find(item => !hasSheetContent(item));
            if (standby && standby.name !== 'Standby' && typeof luckysheet.setSheetName === 'function') {
                const order = sheetOrder(standby, sheets);
                try { luckysheet.setSheetName('Standby', { order: order }); } catch (_) {}
            }
        }
        if (!standby) return { ok: false, message: 'Standby worksheet could not be identified.' };

        // Standby is intentionally an empty working tab, never a backup.
        const order = sheetOrder(standby, sheets);
        const sparse = Array.isArray(standby.celldata) ? standby.celldata : [];
        const dense = Array.isArray(standby.data) ? standby.data : [];
        let maxRow = dense.length - 1;
        let maxCol = dense.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length - 1 : -1), -1);
        sparse.forEach(cell => {
            maxRow = Math.max(maxRow, Number(cell.r) || 0);
            maxCol = Math.max(maxCol, Number(cell.c) || 0);
        });
        if (hasSheetContent(standby) && typeof luckysheet.setCellValue === 'function') {
            for (let row = 0; row <= maxRow; row++) {
                for (let col = 0; col <= maxCol; col++) {
                    luckysheet.setCellValue(row, col, '', { order: order });
                }
            }
        }
        return { ok: true, sheet: standby };
    }

    function removeLegacyShutteringWorksheet() {
        const luckysheet = global.luckysheet;
        if (!luckysheet || typeof luckysheet.setSheetDelete !== 'function') return false;
        const legacy = getWorkbookSheets().find(item => item && item.name === 'Shuttering Takeoff');
        if (!legacy) return true;
        const order = sheetOrder(legacy, getWorkbookSheets());
        try {
            luckysheet.setSheetDelete({ order: order });
            return true;
        } catch (error) {
            console.warn('SAFAR EDGE: could not remove the old Shuttering Takeoff tab:', error);
            return false;
        }
    }

    // Remove only the known, obsolete default worksheet after the consolidated
    // measurement sheet has been written successfully. The exact legacy
    // header signature is required; a same-named unrelated worksheet is kept.
    function removeLegacyMeasurementWorksheet(targetSheet) {
        const luckysheet = global.luckysheet;
        if (!luckysheet || typeof luckysheet.setSheetDelete !== 'function') {
            return { ok: false, removed: false, message: 'Luckysheet sheet-delete API is unavailable.' };
        }

        const sheets = getWorkbookSheets();
        const legacy = sheets.find(item =>
            item && item !== targetSheet &&
            item.name === 'CAD & Sheet Workspace' &&
            legacyHeaderMatches(item)
        );
        if (!legacy) return { ok: true, removed: false };

        // Never remove the only remaining worksheet or the active destination.
        if (sheets.length <= 1 || legacy === targetSheet || !headerMatches(targetSheet)) {
            return { ok: false, removed: false, message: 'Legacy worksheet safety check failed.' };
        }

        // getAllSheets() is already returned in visible tab order. Use its array
        // position rather than the cached sheet.order field, which can be stale
        // after tabs have been added, renamed, restored or reordered.
        const order = sheets.indexOf(legacy);
        if (order < 0) return { ok: false, removed: false, message: 'Legacy worksheet order could not be resolved.' };
        try {
            let callbackCompleted = false;
            luckysheet.setSheetDelete({
                order: order,
                success: function () { callbackCompleted = true; }
            });
            const stillExists = getWorkbookSheets().some(item =>
                item && item.name === 'CAD & Sheet Workspace' && legacyHeaderMatches(item)
            );
            if (stillExists) {
                return {
                    ok: false,
                    removed: false,
                    message: 'Luckysheet setSheetDelete did not remove the legacy worksheet at visible tab position ' + order +
                        (callbackCompleted ? ' (delete callback completed).' : ' (delete callback did not complete).')
                };
            }
            return { ok: true, removed: true };
        } catch (error) {
            console.warn('SAFAR EDGE: could not remove the legacy CAD measurement worksheet:', error);
            return { ok: false, removed: false, message: error.message };
        }
    }

    function cleanMeasurementDescription(description, layer, measurementType) {
        let value = String(description || '').trim();
        const layerText = String(layer || '').trim();
        if (layerText) {
            const escaped = layerText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            value = value.replace(new RegExp('^' + escaped + '\\s*[—–-]\\s*', 'i'), '');
            if (value.toLowerCase() === layerText.toLowerCase()) value = '';
        }
        value = value
            .replace(/\b(?:rcc|concrete|shuttering|formwork|deduct(?:ion)?)\b/ig, '')
            .replace(/\s*[—–-]\s*/g, ' ')
            .replace(/\s+/g, ' ')
            .replace(/^\s+|\s+$/g, '')
            .replace(/^[,;:–—-]+|[,;:–—-]+$/g, '')
            .trim();
        // Avoid repeating the Layer value when the source description merely
        // restates the member name (e.g. Beam — beam side shuttering).
        if (layerText) {
            value = value.replace(new RegExp('\\b' + layerText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'ig'), '').replace(/\s+/g, ' ').trim();
        }
        if (/^side$/i.test(value)) value = 'Side faces';
        if (/^reveal$/i.test(value)) value = 'Reveal';
        if (value) value = value.charAt(0).toUpperCase() + value.slice(1);
        if (!value) {
            if (/deduction/i.test(String(measurementType || ''))) return 'Opening';
            if (/shuttering/i.test(String(measurementType || ''))) return 'Side faces';
            return 'Main section';
        }
        return value;
    }


    const TMT_COEFFICIENTS = { 8: 0.395, 10: 0.617, 12: 0.888, 16: 1.58, 20: 2.47, 25: 3.85 };

    function getLayerMeasurementEnabled(layerName) {
        try {
            const layers = global.CAD && global.CAD.Dimension && typeof global.CAD.Dimension.getLayerSettings === 'function'
                ? global.CAD.Dimension.getLayerSettings() : {};
            return !layers || !layers[layerName] || layers[layerName].measure !== false;
        } catch (_) { return true; }
    }

    function getTmtDiameter(object) {
        const d = object && object.userData || {};
        const candidates = [d.diameterMm, d.barDiameter, d.diameter, d.rebarDiameter, d.tmtDiameter];
        for (const value of candidates) {
            const n = Number(value);
            if (TMT_COEFFICIENTS[n]) return n;
        }
        return 0;
    }

    function getTmtLengthMetres(object) {
        const d = object && object.userData || {};
        const explicit = Number(d.lengthMm || d.barLengthMm || d.length);
        if (Number.isFinite(explicit) && explicit > 0) return explicit / 1000;
        const points = Array.isArray(d.points) ? d.points : null;
        if (points && points.length > 1) {
            let total = 0;
            for (let i = 1; i < points.length; i++) {
                const a = points[i - 1], b = points[i];
                const ax = Number(a.x ?? a[0]), ay = Number(a.y ?? a[1]), az = Number(a.z ?? a[2] ?? 0);
                const bx = Number(b.x ?? b[0]), by = Number(b.y ?? b[1]), bz = Number(b.z ?? b[2] ?? 0);
                if (![ax, ay, az, bx, by, bz].every(Number.isFinite)) return 0;
                total += Math.hypot(bx-ax, by-ay, bz-az);
            }
            return total / 1000;
        }
        const attr = object && object.geometry && object.geometry.getAttribute && object.geometry.getAttribute('position');
        const isCentreline = !!(object && (object.isLine || object.isLineSegments ||
            ['line', 'polyline', 'tmtbar', 'rebar'].includes(String(d.type || '').toLowerCase())));
        if (!isCentreline || !attr || attr.count < 2) return 0;
        if (object.updateMatrixWorld) object.updateMatrixWorld(true);
        let total = 0;
        const p = i => { const v = new global.THREE.Vector3(attr.getX(i), attr.getY(i), attr.getZ(i)); return object.localToWorld ? object.localToWorld(v) : v; };
        for (let i = 1; i < attr.count; i++) total += p(i-1).distanceTo(p(i));
        return total / 1000;
    }

    function buildTmtRows(objects, allSceneObjects) {
        const sceneObjects = Array.isArray(allSceneObjects) ? allSceneObjects : (Array.isArray(objects) ? objects : []);
        const sceneById = new Map();
        sceneObjects.forEach(item => {
            if (!item) return;
            if (item.uuid != null) sceneById.set(String(item.uuid), item);
            if (item.id != null) sceneById.set(String(item.id), item);
        });
        function getUserSpecifiedCasingSpacing(barData) {
            // Generated cage bars store their effective/cover-adjusted spacing in
            // rebarSpacingMm and tmtDistribution.spacingMm. The user's input is
            // retained separately in the host's rebarCageSpec.rows[].cc.
            const explicit = Number(barData.rebarRequestedSpacingMm);
            if (Number.isFinite(explicit) && explicit > 0) return explicit;
            const host = barData.rebarHostId ? sceneById.get(String(barData.rebarHostId)) : null;
            const specRows = host && host.userData && host.userData.rebarCageSpec &&
                Array.isArray(host.userData.rebarCageSpec.rows)
                ? host.userData.rebarCageSpec.rows : [];
            const setId = String(barData.tmtSetId || '');
            const rowMatch = setId.match(/-ROW-(\d+)$/i);
            if (rowMatch) {
                const sourceRow = specRows[Number(rowMatch[1]) - 1];
                const cc = Number(sourceRow && sourceRow.cc);
                if (Number.isFinite(cc) && cc > 0) return cc;
            }
            const groupName = String(barData.rebarGroup || barData.barGroup || '').trim().toLowerCase();
            const dia = Number(barData.diameterMm || barData.dia || 0);
            const sourceRow = specRows.find(row =>
                String(row && row.group || '').trim().toLowerCase() === groupName &&
                Number(row && row.dia) === dia
            );
            const cc = Number(sourceRow && sourceRow.cc);
            return Number.isFinite(cc) && cc > 0 ? cc : '';
        }
        const rows = [];
        const groups = new Map();
        (Array.isArray(objects) ? objects : []).forEach(object => {
            const d = object && object.userData || {};
            const layer = String(d.layer || '');
            if (!/^(TMT Bar|TMT Bars|Rebar)$/i.test(layer) || !getLayerMeasurementEnabled(layer)) return;

            // A reinforcement cage contains several independent bar rules. Do not
            // collapse the whole cage into one line just because old bars share a
            // tmtSetId. Group cage bars by their actual reinforcement row data.
            const isCageBar = !!(d.rebarCageSetId || d.generatedBy === 'SAFAR_EDGE_REBAR_CAGE');
            let key;
            if (isCageBar) {
                const dia = getTmtDiameter(object);
                const length = getTmtLengthMetres(object);
                const dist = d.tmtDistribution || {};
                const spacing = Number(d.rebarSpacingMm || dist.spacingMm) || 0;
                const group = String(d.rebarGroup || d.barGroup || d.barMark || 'Reinforcement');
                key = [
                    'cage', String(d.rebarCageSetId || d.rebarHostId || 'host'),
                    group.toLowerCase(), dia, length.toFixed(6), spacing.toFixed(3)
                ].join('|');
            } else {
                key = d.tmtSetId
                    ? 'set:' + d.tmtSetId
                    : 'entity:' + (object.uuid || object.id || rows.length);
            }
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(object);
        });

        groups.forEach(members => {
            // Count only entities still present in the CAD registry. Deleting an
            // individual bar therefore reduces the reported Nos immediately.
            const object = members[0];
            const d = object && object.userData || {};
            // Re-evaluate cage membership in this grouping scope. The earlier
            // isCageBar variable belongs to the separate object-collection callback.
            const isCageBar = !!(d.rebarCageSetId || d.generatedBy === 'SAFAR_EDGE_REBAR_CAGE');
            const dia = getTmtDiameter(object);
            const length = getTmtLengthMetres(object);
            const nos = members.length;
            const coefficient = TMT_COEFFICIENTS[dia];
            const issues = [];
            if (!dia || !coefficient) issues.push('Set bar diameter in Object Properties');
            if (!Number.isFinite(length) || length <= 0) issues.push('Enter bar length (mm) or provide a CAD centreline');
            const distribution = members.find(member => member.userData && member.userData.tmtDistribution);
            const spacing = isCageBar
                ? getUserSpecifiedCasingSpacing(d)
                : (Number(d.rebarRequestedSpacingMm || d.rebarSpacingMm ||
                    (distribution && distribution.userData.tmtDistribution &&
                     distribution.userData.tmtDistribution.spacingMm)) || '');
            const groupName = String(d.rebarGroup || d.barGroup || '').trim();
            const baseMark = String(d.barMark || d.mark || '').trim();
            const hostObject = d.rebarHostId != null
                ? sceneById.get(String(d.rebarHostId)) : null;
            let gridLocation = String(d.gridLocation || d.grid ||
                (hostObject && hostObject.userData &&
                 (hostObject.userData.gridLocation || hostObject.userData.grid)) || '');
            // The slab's grid location is geometric and may not be stored in
            // userData. Resolve it from the host object using the same grid
            // system used by the concrete/shuttering takeoff.
            if (!gridLocation && hostObject && global.SafarEdgeGridSystem &&
                typeof global.SafarEdgeGridSystem.getGridLocation === 'function') {
                try {
                    gridLocation = String(global.SafarEdgeGridSystem.getGridLocation(hostObject) || '');
                } catch (_) {
                    gridLocation = '';
                }
            }
            rows.push({
                mark: [baseMark, groupName].filter(Boolean).join(' - '),
                member: String(d.rebarMemberType || d.memberType || d.hostMemberType ||
                    (d.rebarCageSetId ? 'RCC Slab' : 'RCC')),
                description: groupName || 'Reinforcement',
                gridLocation,
                nos, spacing,
                length: Number.isFinite(length) && length > 0 ? length : '',
                dia: dia || '', coefficient: coefficient || '',
                quantity: dia && coefficient && Number.isFinite(length) && length > 0 ? nos * length * coefficient : '',
                remarks: issues.join('; ')
            });
        });
        return rows;
    }

    function findSheetByName(name) {
        return getWorkbookSheets().find(item => item && String(item.name || '').trim() === name) || null;
    }

    function renameSheet(sheet, name) {
        if (!sheet || String(sheet.name || '').trim() === name) return sheet;
        const sheets = getWorkbookSheets();
        const order = sheetOrder(sheet, sheets);
        if (typeof global.luckysheet.setSheetName !== 'function') {
            throw new Error('Luckysheet cannot rename worksheet to "' + name + '".');
        }
        global.luckysheet.setSheetName(name, { order: order });
        return findSheetByName(name) || Object.assign({}, sheet, { name: name });
    }

    function getOrCreateReportSheet(name, preferredSheet) {
        let sheet = findSheetByName(name);
        if (sheet) return sheet;
        if (preferredSheet) {
            sheet = renameSheet(preferredSheet, name);
            return findSheetByName(name) || sheet;
        }
        const sheets = getWorkbookSheets();
        // Reuse an existing empty tab before asking Luckysheet to create one.
        // This avoids the delayed-registration behaviour in some bundled builds.
        const blank = sheets.find(item => item &&
            !/^(standby|cad\s*&\s*sheet\s*workspace)$/i.test(String(item.name || '').trim()) &&
            !hasSheetContent(item));
        if (blank) {
            const renamed = renameSheet(blank, name);
            const confirmed = findSheetByName(name);
            if (confirmed) return confirmed;
            if (renamed && String(renamed.name || '') === name) return renamed;
        }
        if (typeof global.luckysheet.setSheetAdd !== 'function') {
            throw new Error('Please add a worksheet named "' + name + '" and retry.');
        }
        const order = sheets.length;
        const index = 'safar_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + Date.now();
        global.luckysheet.setSheetAdd({
            name: name,
            order: order,
            index: index,
            status: 0,
            data: [],
            celldata: [],
            config: {}
        });
        sheet = findSheetByName(name);
        if (sheet) return sheet;
        // Some Luckysheet builds update their sheet list on the next render cycle.
        if (typeof global.luckysheet.refresh === 'function') {
            try { global.luckysheet.refresh(); } catch (_) {}
        }
        sheet = findSheetByName(name);
        if (sheet) return sheet;
        throw new Error('Luckysheet did not register the "' + name + '" worksheet. Existing worksheets were left unchanged.');
    }

    function clearReportCells(sheet, order, columns, maxReportRow) {
        const sparse = Array.isArray(sheet.celldata) ? sheet.celldata : [];
        const dense = Array.isArray(sheet.data) ? sheet.data : [];
        const cleared = new Set();
        const clearValue = (row, col) => {
            if (!Number.isInteger(row) || !Number.isInteger(col) ||
                row < 0 || row > maxReportRow || col < 0 || col >= columns) return;
            const key = row + ':' + col;
            if (cleared.has(key)) return;
            cleared.add(key);
            writeCell(order, row, col, '');
        };
        if (sparse.length) {
            sparse.forEach(cell => {
                if (!cell) return;
                const row = Number(cell.r), col = Number(cell.c);
                if (Number.isInteger(row) && Number.isInteger(col) &&
                    row <= maxReportRow && col < columns && cellText(cell.v) !== '') {
                    clearValue(row, col);
                }
            });
        } else {
            dense.forEach((rowData, row) => {
                if (row > maxReportRow || !Array.isArray(rowData)) return;
                for (let col = 0; col < Math.min(columns, rowData.length); col++) {
                    if (rowData[col] && cellText(rowData[col]) !== '') clearValue(row, col);
                }
            });
        }
    }

    function writeSingleReportSheet(sheet, title, headings, dataRows, isConcrete) {
        const sheets = getWorkbookSheets();
        const order = sheetOrder(sheet, sheets);
        const lastReportRow = Math.max(25, dataRows.length + 4);
        clearReportCells(sheet, order, 13, lastReportRow);

        // Merge the title horizontally so the full heading is visible.
        // Only title and heading rows receive colour; all report body cells
        // remain white with dark text.
        if (global.luckysheet && typeof global.luckysheet.setRangeMerge === 'function') {
            try {
                global.luckysheet.setRangeMerge(
                    'horizontal',
                    { row: [0, 0], column: [0, 12] },
                    Number(order)
                );
            } catch (error) {
                console.warn('SAFAR EDGE report title merge skipped', error);
            }
        }

        const format = (row, col, key, value) => {
            if (!global.luckysheet || typeof global.luckysheet.setCellFormat !== 'function') return;
            try { global.luckysheet.setCellFormat(row, col, key, value, { order: order }); }
            catch (error) { console.warn('SAFAR EDGE report formatting skipped', error); }
        };
        writeCell(order, 0, 0, title);
        for (let col = 0; col < 13; col++) {
            format(0, col, 'bg', '#173B4D');
            format(0, col, 'fc', '#FFFFFF');
            format(0, col, 'bl', 1);
            format(0, col, 'fs', 12);
            format(0, col, 'ht', 1);
        }

        headings.forEach((heading, col) => {
            writeCell(order, 1, col, heading);
            format(1, col, 'bg', '#DCE8EE');
            format(1, col, 'fc', '#183746');
            format(1, col, 'bl', 1);
            format(1, col, 'fs', 10);
            format(1, col, 'ht', 1);
        });

        dataRows.forEach((values, index) => {
            const row = index + 2;
            values.forEach((value, col) => writeCell(order, row, col, value == null ? '' : value));
        });
        dataRows.forEach((values, index) => {
            const row = index + 2;
            if (isConcrete) applyMeasurementNumberFormat(row, order);
            else applyTmtNumberFormat(row, order);
        });

        // Refresh the worksheet first, then apply number formats.
        // This prevents the refresh from overriding the first formatting pass.
        const schedule = global.setTimeout || setTimeout;

        schedule(() => {
            dataRows.forEach((values, index) => {
                const row = index + 2;

                // First apply the selected number formats.
                if (isConcrete) {
                    applyMeasurementNumberFormat(row, order);
                } else {
                    applyTmtNumberFormat(row, order);
                }

                // Regenerate Luckysheet's displayed text (m)
                // using the newly applied number format.
                values.forEach((value, col) => {
                    if (typeof value === 'number' && Number.isFinite(value)) {
                        writeCell(order, row, col, value);
                    }
                });
            });

            if (global.luckysheet &&
                typeof global.luckysheet.refresh === 'function') {
                try {
                    global.luckysheet.refresh();
                } catch (_) {}
            }
        }, 80);

        return { order: order, sheetName: sheet.name || title };
    }

    function writeMeasurementRows(sheet, rows, allCadObjects, allSceneObjects) {
        if (!sheet) throw new Error('Measurement worksheet was not identified.');
        const tmtRows = buildTmtRows(allCadObjects || [], allSceneObjects || allCadObjects || []);
        const concreteSheet = getOrCreateReportSheet('Concrete & Shuttering', sheet);
        const tmtSheet = getOrCreateReportSheet('TMT Bars', null);

        const concreteValues = rows.map((item, index) => [
            index + 1, item.measurementType || 'Concrete', item.layer || '',
            item.description || '', item.gridLocation || '', item.nos, item.nosFactor,
            item.length, item.width, item.height, item.quantity, item.unit, item.remarks || ''
        ]);

        const shownTmtGridLocations = new Set();

        const tmtValues = tmtRows.map((item, index) => {
            const member = item.member || item.memberType || 'RCC Slab';
            const grid = String(item.gridLocation || '').trim();

            // Show Grid Location only once for the same member and grid.
            const gridKey = `${member}|${grid}`;
            const displayGrid = grid && !shownTmtGridLocations.has(gridKey)
                ? grid
                : '';

            if (grid) shownTmtGridLocations.add(gridKey);

            return [
                index + 1, 'TMT Bar',
                member,
                item.description || item.mark || 'Reinforcement',
                displayGrid, item.dia, item.spacing, item.nos, 1,
                item.length, item.coefficient, item.quantity, item.remarks || ''
            ];
        });

        const concreteResult = writeSingleReportSheet(
            concreteSheet, 'CONCRETE / SHUTTERING MEASUREMENT', HEADERS, concreteValues, true
        );
        const tmtResult = writeSingleReportSheet(
            tmtSheet, 'TMT BAR MEASUREMENT',
            ['Sl No', 'Measurement Type', 'Member', 'Description', 'Grid Location',
             'Dia (mm)', 'C/C (mm)', 'Nos', 'Nos (Factor)', 'Length (m)',
             'Coefficient (kg/m)', 'Quantity (kg)', 'Remarks'],
            tmtValues, false
        );

        const manager = global.SafarEdgeProjectFiles;
        if (manager && typeof manager.markDirty === 'function') manager.markDirty();
        if (typeof global.luckysheet.refresh === 'function') {
            try { global.luckysheet.refresh(); } catch (_) {}
        }
        return {
            order: concreteResult.order,
            sheetName: concreteResult.sheetName,
            concreteSheet: concreteResult.sheetName,
            tmtSheet: tmtResult.sheetName
        };
    }

    function layerFromDescription(description) {
        const text = String(description || '').trim();
        if (!text) return 'Unclassified';
        return text.split(/\s+[—–-]\s+/)[0].trim() || 'Unclassified';
    }

    function buildCombinedMeasurementRows(concreteRows, sourceObjects, strictSourceScope) {
        const concrete = (concreteRows || []).map(row => {
            const deduction = Number(row.quantity) < 0 || /\bdeduction\b/i.test(String(row.description || ''));
            const original = String(row.description || 'Concrete measurement');
            const layer = row.layer || layerFromDescription(original);
            const description = cleanMeasurementDescription(original, layer, 'Concrete');
            return Object.assign({}, row, {
                measurementType: 'Concrete', layer,
                description: deduction ? 'Deduction — ' + (description || 'Opening') : description,
                remarks: row.remarks || ''
            });
        });

        let shuttering = [];
        const shutterEngine = global.SafarEdgeShutteringTakeoff;
        if (shutterEngine && typeof shutterEngine.calculate === 'function') {
            const result = shutterEngine.calculate();
            shuttering = (result && Array.isArray(result.rows) ? result.rows : []).map(row => {
                const deduction = Number(row.quantity) < 0 || /\bdeduction\b/i.test(String(row.description || ''));
                const original = String(row.description || 'Shuttering measurement');
                const layer = row.layer || layerFromDescription(original);
                const description = cleanMeasurementDescription(original, layer, 'Shuttering');
                return Object.assign({}, row, {
                    measurementType: 'Shuttering', layer,
                    description: deduction ? 'Deduction — ' + (description || 'Opening') : description,
                    remarks: row.remarks || ''
                });
            });
        }

        // In selected-object mode the shuttering engine may return rows for the
        // entire drawing. Keep only rows whose source object belongs to the
        // current selection. Unkeyed rows cannot safely be attributed.
        const scopedObjectKeys = new Set(
            (Array.isArray(sourceObjects) ? sourceObjects : [])
                .filter(Boolean)
                .map(object => String(object.uuid || object.id || object.name || ''))
                .filter(Boolean)
        );
        if (strictSourceScope) {
            shuttering = shuttering.filter(row => {
                const key = String(row.objectKey || '');
                return !!key && scopedObjectKeys.has(key);
            });
        }

        // Index rows by object key once. The previous implementation filtered
        // both complete row arrays for every CAD object and repeatedly called
        // indexOf(), producing O(objects × rows) work on large drawings.
        const concreteByKey = new Map();
        const shutteringByKey = new Map();
        const indexRows = (rows, map) => rows.forEach(row => {
            const key = String(row.objectKey || '');
            if (!key) return;
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(row);
        });
        indexRows(concrete, concreteByKey);
        indexRows(shuttering, shutteringByKey);

        const ordered = [];
        const usedConcrete = new Set();
        const usedShuttering = new Set();
        const members = Array.isArray(sourceObjects) ? sourceObjects : [];
        const objectByKey = new Map();
        members.forEach(object => {
            const key = String(object && (object.uuid || object.id || object.name) || '');
            if (!key) return;
            if (!objectByKey.has(key)) objectByKey.set(key, object);
            const memberConcrete = concreteByKey.get(key) || [];
            const memberShuttering = shutteringByKey.get(key) || [];
            memberConcrete.forEach(row => { ordered.push(row); usedConcrete.add(row); });
            memberShuttering.forEach(row => { ordered.push(row); usedShuttering.add(row); });
        });

        // Preserve unmatched legacy rows only in All mode. In selected mode,
        // appending them would reintroduce measurements outside the selection.
        if (!strictSourceScope) {
            concrete.forEach(row => { if (!usedConcrete.has(row)) ordered.push(row); });
            shuttering.forEach(row => { if (!usedShuttering.has(row)) ordered.push(row); });
        }

        // Resolve grid locations in one batch so each drawing plane's grid
        // axes are indexed only once, not once for every spreadsheet row.
        const gridApi = global.SafarEdgeGridSystem;
        const gridSources = [];
        const seenGridSources = new Set();
        ordered.forEach(row => {
            const source = objectByKey.get(String(row.objectKey || ''));
            if (source && !seenGridSources.has(source)) {
                seenGridSources.add(source);
                gridSources.push(source);
            }
        });
        let gridLocations = new Map();
        if (gridApi && typeof gridApi.getGridLocations === 'function') {
            gridLocations = gridApi.getGridLocations(gridSources);
        } else if (gridApi && typeof gridApi.getGridLocation === 'function') {
            gridSources.forEach(source => gridLocations.set(source, gridApi.getGridLocation(source)));
        }
        return ordered.map((row, index) => {
            const source = objectByKey.get(String(row.objectKey || ''));
            const gridLocation = source ? (gridLocations.get(source) || '') : '';
            return Object.assign({}, row, { slNo: index + 1, gridLocation });
        });
    }

    function getTmtObjectsForSelection(allObjects, selectedObjects) {
        const selectedIds = new Set();
        const selectedTmt = new Set();
        (selectedObjects || []).forEach(object => {
            if (!object) return;
            if (object.uuid != null) selectedIds.add(String(object.uuid));
            if (object.id != null) selectedIds.add(String(object.id));
            const d = object.userData || {};
            if (/^(TMT Bar|TMT Bars|Rebar)$/i.test(String(d.layer || ''))) selectedTmt.add(object);
        });
        return (Array.isArray(allObjects) ? allObjects : []).filter(object => {
            if (!object) return false;
            if (selectedTmt.has(object)) return true;
            const d = object.userData || {};
            const hostId = d.rebarHostId != null ? String(d.rebarHostId) : '';
            if (hostId && selectedIds.has(hostId)) return true;
            // Also support older generated cages that stored the host UUID in
            // the parent reference rather than rebarHostId.
            let parent = object.parent;
            while (parent) {
                if ((parent.uuid != null && selectedIds.has(String(parent.uuid))) ||
                    (parent.id != null && selectedIds.has(String(parent.id)))) return true;
                parent = parent.parent;
            }
            return false;
        });
    }

    function syncFromMenu(options) {
        options = options || {};
        const isAutomatic = options.source === 'auto';
        if (!global.CAD || typeof global.CAD.createContext !== 'function') {
            return { ok: false, message: 'CAD is not ready. Wait for the drawing workspace to finish loading.' };
        }
        if (!global.luckysheet || typeof global.luckysheet.setCellValue !== 'function' ||
            typeof global.luckysheet.getAllSheets !== 'function') {
            return { ok: false, message: 'Spreadsheet is not ready. Open the Spreadsheet tab, wait for it to load, and retry.' };
        }
        if (isSyncing) return { ok: false, message: 'A measurement update is already running. Please wait.' };

        let objects;
        let allObjects;
        let rows;
        let selectionMode;
        try {
            const context = global.CAD.createContext();
            allObjects = context && typeof context.getObjects === 'function' ? context.getObjects() : [];
            const selectedObjects = context && typeof context.getSelectedObjects === 'function'
                ? context.getSelectedObjects().filter(Boolean) : [];
            // If the user has already preselected entities, measure them directly
            // without displaying a scope prompt.
            // Scope is never remembered. A current preselection wins automatically;
            // otherwise the caller must explicitly choose All in the on-canvas popup.
            selectionMode = options.selectionMode;
            if (!selectionMode) selectionMode = selectedObjects.length ? 'objects' : null;
            if (isAutomatic) selectionMode = 'all';
            if (!selectionMode) {
                return {
                    ok: false,
                    needsScopeChoice: true,
                    message: 'Select drawing objects or choose All.'
                };
            }
            if (selectionMode === 'objects' && selectedObjects.length === 0) {
                return {
                    ok: false,
                    needsScopeChoice: true,
                    message: 'Select drawing objects, then click MEASURE.'
                };
            }
            objects = selectionMode === 'objects' ? selectedObjects : allObjects;
            const state = context && typeof context.getState === 'function' ? context.getState() : {};
            const currentUnit = getCurrentDrawingUnit(context);
            const outputUnit = getOutputUnit(currentUnit);
            rows = buildMeasurementRows(
                objects,
                getMroundMultiple(MEASUREMENT_MROUND_KEY, 0.001, LEGACY_MEASUREMENT_DECIMALS_KEY, 3),
                getMroundMultiple(QUANTITY_MROUND_KEY, 0.01, LEGACY_QUANTITY_DECIMALS_KEY, 2),
                currentUnit,
                outputUnit
            );
            rows = buildCombinedMeasurementRows(rows, objects, selectionMode === 'objects');
        } catch (error) {
            return { ok: false, message: 'Unable to read CAD objects: ' + error.message };
        }

        // Do not create a blank takeoff worksheet for automatic updates when
        // the edit produced no supported closed-shape measurement rows.
        if (isAutomatic && rows.length === 0 && !findMeasurementSheet()) {
            return { ok: true, objectCount: 0, rowCount: 0, sheetName: '', message: '' };
        }

        const ensured = ensureMeasurementSheetForManualSync();
        if (!ensured.ok) return ensured;
        const standbyResult = ensureStandbySheet();
        if (!standbyResult.ok) return standbyResult;

        // Do not enter ensureHeaders()/writeMeasurementRows() until Luckysheet's
        // internal active and target worksheet grids are fully available.
        if (!isSpreadsheetGridReady(ensured.sheet)) {
            return {
                ok: false,
                message: 'The spreadsheet is still initializing. Please wait a moment and retry.'
            };
        }

        const supportedCount = objects.reduce((count, object) => {
            try { return count + (getEntityKind(object) ? 1 : 0); }
            catch (_) { return count; }
        }, 0);
        isSyncing = true;
        try {
            // TMT rows must follow the same measurement scope as the current
            // concrete takeoff. For a selected host, include only bars directly
            // selected or generated for that host; never import other members'
            // reinforcement from the entire drawing.
            const tmtScopeObjects = selectionMode === 'objects'
                ? getTmtObjectsForSelection(allObjects, objects)
                : allObjects;
            const target = writeMeasurementRows(ensured.sheet, rows, tmtScopeObjects, allObjects);
            return {
                ok: true,
                objectCount: supportedCount,
                rowCount: rows.length,
                sheetName: target.sheetName,
                // Unsupported, open or irregular entities are silently skipped.
                message: ''
            };
        } catch (error) {
            console.error('SAFAR EDGE manual measurement update failed:', error);
            return { ok: false, message: 'Measurement writing failed: ' + error.message };
        } finally {
            isSyncing = false;
        }
    }

    function sync() {
        if (isSyncing) return false;
        if (!global.CAD || typeof global.CAD.createContext !== 'function') return false;
        if (!global.luckysheet || typeof global.luckysheet.setCellValue !== 'function') return false;

        const sheet = findMeasurementSheet();
        if (!sheet) return false;

        let rows;
        try {
            const context = global.CAD.createContext();
            let objects = context && typeof context.getObjects === 'function'
                ? context.getObjects()
                : [];
            const currentUnit = getCurrentDrawingUnit(context);
            const outputUnit = getOutputUnit(currentUnit);
            rows = buildMeasurementRows(
                objects,
                getMroundMultiple(MEASUREMENT_MROUND_KEY, 0.001, LEGACY_MEASUREMENT_DECIMALS_KEY, 3),
                getMroundMultiple(QUANTITY_MROUND_KEY, 0.01, LEGACY_QUANTITY_DECIMALS_KEY, 2),
                currentUnit,
                outputUnit
            );
            rows = buildCombinedMeasurementRows(rows);
        } catch (error) {
            console.error('SAFAR EDGE measurement calculation failed:', error);
            return false;
        }

        isSyncing = true;
        try {
            const standbyResult = ensureStandbySheet();
            if (!standbyResult.ok) return false;
            writeMeasurementRows(sheet, rows, objects);
        } catch (error) {
            console.error('SAFAR EDGE measurement takeoff update failed:', error);
            return false;
        } finally {
            isSyncing = false;
        }
        return true;
    }

    function auditCurrentDrawing() {
        if (!global.CAD || typeof global.CAD.createContext !== 'function') {
            return { ok: false, message: 'CAD is not ready.' };
        }
        const objects = global.CAD.createContext().getObjects() || [];
        const supported = [];
        const issues = [];
        objects.forEach((object, index) => {
            const kind = getEntityKind(object);
            if (!kind) return;
            const bounds = getBounds(object);
            if (!bounds || bounds.length <= 1e-9 || bounds.width <= 1e-9) {
                issues.push({ index, kind, issue: 'Missing or zero plan dimensions' });
                return;
            }
            if (kind === 'solid') {
                const height = Number(object.userData && object.userData.height) || bounds.height;
                if (!Number.isFinite(height) || height <= 1e-9) {
                    issues.push({ index, kind, issue: 'Missing or zero extrusion height' });
                    return;
                }
            }
            if (kind === 'circle' || (kind === 'solid' && String((object.userData || {}).profileType).toLowerCase() === 'circle')) {
                const radius = Number(object.userData && object.userData.radius);
                if (!Number.isFinite(radius) || radius <= 1e-9) {
                    issues.push({ index, kind, issue: 'Missing or invalid circle radius' });
                    return;
                }
            }
            supported.push(object);
        });
        const unit = getCurrentDrawingUnit(global.CAD.createContext());
        const rows = buildMeasurementRows(objects, 0.001, 0.01, unit, getOutputUnit(unit));
        const quantityMultiple = getMroundMultiple(QUANTITY_MROUND_KEY, 0.01, LEGACY_QUANTITY_DECIMALS_KEY, 2);
        const quantityIssues = rows.filter(row => {
            const expected = row.nos * (Number(row.nosFactor) || 1) * row.length * row.width * (row.height === '' ? 1 : row.height);
            return !Number.isFinite(row.quantity) || Math.abs(row.quantity - mround(expected, quantityMultiple)) > 1e-8;
        }).length;
        return {
            ok: issues.length === 0 && quantityIssues === 0,
            totalObjects: objects.length, supportedObjects: supported.length,
            measurementRows: rows.length, geometryIssues: issues, quantityIssues
        };
    }

    function readAutoUpdatePreference() {
        try {
            return global.localStorage.getItem(AUTO_UPDATE_STORAGE_KEY) === '1';
        } catch (_) {
            return false;
        }
    }

    function updateMeasureButton() {
        const button = global.document && global.document.getElementById('cad-st-measure');
        if (!button) return;
        button.textContent = 'MEASURE';
        button.style.background = autoUpdateEnabled ? '#0f766e' : '#2a2a2a';
        button.style.borderColor = autoUpdateEnabled ? '#14b8a6' : '#444';
        button.style.color = '#fff';
        button.title = 'Left-click: update measurement sheet | Right-click: Auto Update ' +
            (autoUpdateEnabled ? 'ON' : 'OFF');
        button.setAttribute('aria-pressed', autoUpdateEnabled ? 'true' : 'false');
    }

    function closeSettingsMenu() {
        if (settingsMenuEl) {
            settingsMenuEl.remove();
            settingsMenuEl = null;
        }
        if (outsideMenuHandler) {
            global.document.removeEventListener('pointerdown', outsideMenuHandler, true);
            outsideMenuHandler = null;
        }
    }

    function showSettings(clientX, clientY) {
        closeSettingsMenu();
        const menu = global.document.createElement('div');
        menu.id = 'cad-measurement-settings-menu';
        menu.style.cssText = [
            'position:fixed', 'z-index:100000', 'min-width:220px', 'padding:9px 11px',
            'background:#252526', 'color:#eee', 'border:1px solid #555',
            'border-radius:5px', 'box-shadow:0 6px 18px rgba(0,0,0,.45)',
            'font:12px Segoe UI,Arial,sans-serif', 'max-height:calc(100vh - 12px)', 'overflow-y:auto'
        ].join(';');

        const title = global.document.createElement('div');
        title.textContent = 'Measurement Settings';
        title.style.cssText = 'font-weight:600;padding:2px 2px 8px;border-bottom:1px solid #444;margin-bottom:8px;';
        menu.appendChild(title);

        const cadContext = global.CAD && typeof global.CAD.createContext === 'function'
            ? global.CAD.createContext() : null;
        const currentUnit = getCurrentDrawingUnit(cadContext);
        const selectedOutputUnit = getOutputUnit(currentUnit);
        const currentLine = global.document.createElement('div');
        currentLine.style.cssText = 'padding:5px 2px;color:#ccc;';
        currentLine.textContent = 'Current drawing unit: ' + currentUnit.toUpperCase();
        menu.appendChild(currentLine);

        const outputLabel = global.document.createElement('label');
        outputLabel.style.cssText = 'display:flex;flex-direction:column;gap:5px;padding:5px 2px;color:#eee;';
        const outputCaption = global.document.createElement('span');
        outputCaption.textContent = 'Measurement output unit';
        const outputSelect = global.document.createElement('select');
        outputSelect.style.cssText = 'width:100%;padding:5px;background:#333;color:#fff;border:1px solid #666;border-radius:3px;';
        [['mm','Millimetre (mm)'],['cm','Centimetre (cm)'],['m','Metre (m)'],['inch','Inch (in)'],['ft','Foot (ft)']].forEach(([value, labelText]) => {
            const option = global.document.createElement('option');
            option.value = value; option.textContent = labelText;
            outputSelect.appendChild(option);
        });
        outputSelect.value = selectedOutputUnit;
        outputLabel.appendChild(outputCaption);
        outputLabel.appendChild(outputSelect);
        menu.appendChild(outputLabel);

        const conversion = global.document.createElement('div');
        conversion.style.cssText = 'color:#9ca3af;font-size:11px;line-height:1.45;padding:5px 2px 7px;border-bottom:1px solid #444;margin-bottom:5px;';
        const updateConversionText = () => {
            const details = conversionDescription(currentUnit, outputSelect.value);
            conversion.textContent = details.note + ' ' + details.linear + '; ' + details.area + '; ' + details.volume;
        };
        updateConversionText();
        outputSelect.addEventListener('change', () => {
            setOutputUnit(outputSelect.value);
            updateConversionText();
            if (autoUpdateEnabled) scheduleSync(0);
        });
        menu.appendChild(conversion);

        const settingsDivider = global.document.createElement('div');
        settingsDivider.style.cssText = 'border-top:1px solid #444;margin:7px 0;';
        menu.appendChild(settingsDivider);

        function addSettingSelect(captionText, options, currentValue, onChange) {
            const wrapper = global.document.createElement('label');
            wrapper.style.cssText = 'display:flex;flex-direction:column;gap:4px;padding:5px 2px;color:#eee;';
            const caption = global.document.createElement('span');
            caption.textContent = captionText;
            const select = global.document.createElement('select');
            select.style.cssText = 'width:100%;padding:5px;background:#333;color:#fff;border:1px solid #666;border-radius:3px;';
            options.forEach(optionData => {
                const option = global.document.createElement('option');
                option.value = optionData[0];
                option.textContent = optionData[1];
                select.appendChild(option);
            });
            select.value = currentValue;
            select.addEventListener('change', () => onChange(select.value));
            wrapper.appendChild(caption);
            wrapper.appendChild(select);
            menu.appendChild(wrapper);
            return select;
        }

        const roundingMode = getRoundingMode();
        addSettingSelect('Rounding method', [
            ['NONE', 'None — keep full calculated value'],
            ['ROUND', 'ROUND — nearest increment'],
            ['ROUNDUP', 'ROUNDUP — away from zero'],
            ['ROUNDDOWN', 'ROUNDDOWN — toward zero'],
            ['MROUND', 'MROUND — nearest multiple'],
            ['CEILING', 'CEILING — next higher multiple'],
            ['FLOOR', 'FLOOR — next lower multiple']
        ], roundingMode, value => {
            setRoundingMode(value);
            if (autoUpdateEnabled) scheduleSync(0);
        });

        const measurementMultiple = getMroundMultiple(MEASUREMENT_MROUND_KEY, 0.001, LEGACY_MEASUREMENT_DECIMALS_KEY, 3);
        const quantityMultiple = getMroundMultiple(QUANTITY_MROUND_KEY, 0.01, LEGACY_QUANTITY_DECIMALS_KEY, 2);
        function addIncrementInput(captionText, storageKey, currentValue) {
            const wrapper = global.document.createElement('label');
            wrapper.style.cssText = 'display:flex;flex-direction:column;gap:4px;padding:5px 2px;color:#eee;';
            const caption = global.document.createElement('span');
            caption.textContent = captionText;
            const input = global.document.createElement('input');
            input.type = 'number'; input.min = '0.000000001'; input.step = 'any'; input.value = String(currentValue);
            input.style.cssText = 'width:100%;box-sizing:border-box;padding:5px;background:#333;color:#fff;border:1px solid #666;border-radius:3px;';
            input.addEventListener('change', () => {
                if (!setMroundMultiple(storageKey, input.value)) {
                    input.value = String(currentValue);
                    return;
                }
                if (autoUpdateEnabled) scheduleSync(0);
            });
            wrapper.appendChild(caption); wrapper.appendChild(input); menu.appendChild(wrapper);
            return input;
        }
        addIncrementInput('Measurement rounding increment (Length / Width / Height)', MEASUREMENT_MROUND_KEY, measurementMultiple);
        addIncrementInput('Quantity rounding increment', QUANTITY_MROUND_KEY, quantityMultiple);
        const roundingHint = global.document.createElement('div');
        roundingHint.textContent = 'Example: 0.01 = 2 decimal places; 1 = whole numbers. None ignores both increments.';
        roundingHint.style.cssText = 'color:#aaa;font-size:11px;line-height:1.4;padding:2px 2px 7px;';
        menu.appendChild(roundingHint);

        const numberSettings = getNumberFormatSettings();
        addSettingSelect('Spreadsheet number format', [
            ['General', 'General — no forced decimals'],
            ['Number', 'Number — grouped digits and decimals'],
            ['Accounting', 'Accounting — aligned currency'],
            ['Currency', 'Currency — currency symbol'],
            ['Scientific', 'Scientific — exponential notation']
        ], numberSettings.format, value => {
            try { global.localStorage.setItem(NUMBER_FORMAT_KEY, value); } catch (_) {}
            if (autoUpdateEnabled) scheduleSync(0);
        });
        addSettingSelect('Decimal places (Number / Accounting / Currency / Scientific)',
            Array.from({length: 9}, (_, index) => [String(index), String(index)]),
            String(numberSettings.decimals), value => {
                try { global.localStorage.setItem(NUMBER_DECIMALS_KEY, value); } catch (_) {}
                if (autoUpdateEnabled) scheduleSync(0);
            });
        addSettingSelect('Currency symbol', [['₹','₹ — Indian Rupee'],['$','$ — US Dollar'],['€','€ — Euro'],['£','£ — Pound'],['¥','¥ — Yen']],
            numberSettings.symbol, value => {
                try { global.localStorage.setItem(CURRENCY_SYMBOL_KEY, value); } catch (_) {}
                if (autoUpdateEnabled) scheduleSync(0);
            });
        const numberFormatHint = global.document.createElement('div');
        numberFormatHint.textContent = 'Number format controls display only. General preserves full precision. Rounding settings change calculated measurement values.';
        numberFormatHint.style.cssText = 'color:#aaa;font-size:11px;line-height:1.4;padding:4px 2px 7px;';
        menu.appendChild(numberFormatHint);

        const label = global.document.createElement('label');
        label.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer;padding:4px 2px;';
        const checkbox = global.document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = autoUpdateEnabled;
        checkbox.style.cssText = 'accent-color:#0d9488;';
        const text = global.document.createElement('span');
        text.textContent = 'Auto Update Measurements';
        label.appendChild(checkbox);
        label.appendChild(text);
        menu.appendChild(label);

        const note = global.document.createElement('div');
        note.textContent = 'Default: OFF. When ON, updates run after CAD edits (not continuously). Manual update remains available by left-clicking MEASURE.';
        note.style.cssText = 'color:#aaa;font-size:11px;line-height:1.4;padding:7px 2px 1px;max-width:245px;';
        menu.appendChild(note);

        checkbox.addEventListener('change', () => {
            setAutoUpdateEnabled(checkbox.checked);
            closeSettingsMenu();
        });

        global.document.body.appendChild(menu);
        settingsMenuEl = menu;
        const rect = menu.getBoundingClientRect();
        menu.style.left = Math.max(6, Math.min(clientX, global.innerWidth - rect.width - 6)) + 'px';
        menu.style.top = Math.max(6, Math.min(clientY, global.innerHeight - rect.height - 6)) + 'px';

        outsideMenuHandler = event => {
            if (settingsMenuEl && !settingsMenuEl.contains(event.target) &&
                event.target.id !== 'cad-st-measure') closeSettingsMenu();
        };
        global.document.addEventListener('pointerdown', outsideMenuHandler, true);
    }

    function setAutoUpdateEnabled(enabled) {
        autoUpdateEnabled = !!enabled;
        try {
            global.localStorage.setItem(AUTO_UPDATE_STORAGE_KEY, autoUpdateEnabled ? '1' : '0');
        } catch (_) {}
        updateMeasureButton();

        if (autoUpdateEnabled) {
            // Perform one reconciliation when enabled. Subsequent updates are
            // triggered only by completed CAD mutation/history events.
            scheduleSync(0);
        } else if (syncTimer !== null) {
            global.clearTimeout(syncTimer);
            syncTimer = null;
        }
        return autoUpdateEnabled;
    }

    function scheduleSync(delay) {
        if (!autoUpdateEnabled || isSyncing) return;
        if (syncTimer !== null) global.clearTimeout(syncTimer);
        const wait = Number.isFinite(Number(delay)) ? Math.max(0, Number(delay)) : 180;
        syncTimer = global.setTimeout(function () {
            syncTimer = null;
            if (!autoUpdateEnabled || isSyncing) return;

            // A fixed timeout alone is not sufficient: Luckysheet may have
            // created its worksheet configs but not its internal cell grid.
            if (!isSpreadsheetGridReady()) {
                if (autoSyncRetryCount < MAX_AUTO_SYNC_RETRIES) {
                    autoSyncRetryCount += 1;
                    scheduleSync(AUTO_SYNC_RETRY_DELAY);
                } else {
                    autoSyncRetryCount = 0;
                    console.debug(
                        'SAFAR EDGE automatic measurement update was deferred because the spreadsheet grid did not become ready.'
                    );
                }
                return;
            }

            const result = syncFromMenu({ source: 'auto' });
            if (!result || !result.ok) {
                const notReady = result &&
                    /spreadsheet is still initializing|spreadsheet is not ready|spreadsheet.*not ready/i.test(result.message || '');
                if (notReady && autoSyncRetryCount < MAX_AUTO_SYNC_RETRIES) {
                    autoSyncRetryCount += 1;
                    scheduleSync(AUTO_SYNC_RETRY_DELAY);
                    return;
                }
                autoSyncRetryCount = 0;
                // Keep automatic updates quiet; manual MEASURE provides
                // actionable feedback if the workbook is not ready.
                console.debug('SAFAR EDGE automatic measurement update was skipped.', result && result.message);
            } else {
                autoSyncRetryCount = 0;
            }
        }, wait);
    }

    function initialize() {
        // Auto Update is OFF unless the user explicitly enabled it earlier.
        // There is deliberately no interval, polling loop or idle drawing scan.
        autoUpdateEnabled = readAutoUpdatePreference();
        updateMeasureButton();
        const button = global.document && global.document.getElementById('cad-st-measure');
        if (button && !button.dataset.measureContextBound) {
            button.dataset.measureContextBound = '1';
            button.addEventListener('contextmenu', event => {
                event.preventDefault();
                event.stopPropagation();
                showSettings(event.clientX, event.clientY);
            });
        }

        // Reconcile once on startup only if Auto Update was previously enabled.
        // Project restoration schedules another sync after its workbook is ready.
        if (autoUpdateEnabled) scheduleSync(500);
    }

    global.SafarEdgeMeasurements = {
        headers: HEADERS.slice(),
        initialize: initialize,
        sync: sync,
        syncFromMenu: syncFromMenu,
        scheduleSync: scheduleSync,
        showSettings: showSettings,
        setAutoUpdateEnabled: setAutoUpdateEnabled,
        isAutoUpdateEnabled: () => autoUpdateEnabled,
        // Exposed for deterministic unit testing and diagnostics.
        buildMeasurementRows: buildMeasurementRows,
        buildCombinedMeasurementRows: buildCombinedMeasurementRows,
        cleanMeasurementDescription: cleanMeasurementDescription,
        ensureStandbySheet: ensureStandbySheet,
        removeLegacyShutteringWorksheet: removeLegacyShutteringWorksheet,
        removeLegacyMeasurementWorksheet: removeLegacyMeasurementWorksheet,
        triangleMeshVolume: triangleMeshVolume,
        cutoutProfileDimensions: cutoutProfileDimensions,
        decomposeOrthogonalProfile: decomposeOrthogonalProfile,
        getRoundingMode: getRoundingMode,
        setRoundingMode: setRoundingMode,
        getNumberFormatSettings: getNumberFormatSettings,
        getMeasurementSettingsSnapshot: () => ({
            roundingMode: getRoundingMode(),
            measurementIncrement: getMroundMultiple(MEASUREMENT_MROUND_KEY, 0.001, LEGACY_MEASUREMENT_DECIMALS_KEY, 3),
            quantityIncrement: getMroundMultiple(QUANTITY_MROUND_KEY, 0.01, LEGACY_QUANTITY_DECIMALS_KEY, 2),
            numberFormat: getNumberFormatSettings()
        }),
        getNumberFormatCode: getNumberFormatCode,
        applyRounding: mround,
        auditCurrentDrawing: auditCurrentDrawing,
        getEntityKind: getEntityKind,
        getCurrentDrawingUnit: getCurrentDrawingUnit,
        getOutputUnit: getOutputUnit,
        setOutputUnit: setOutputUnit,
        conversionDescription: conversionDescription,
        mround: mround,
        getMroundMultiple: getMroundMultiple,
        setMroundMultiple: setMroundMultiple
    };
})(window);
