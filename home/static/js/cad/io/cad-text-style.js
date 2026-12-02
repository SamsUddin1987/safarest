/* SAFAR EDGE — PDF font recognition and text-style metadata.
 * Preserves the font reported by the PDF and maps common PDF/PostScript names
 * to practical browser font families. This is a mapping/fallback layer, not
 * an SHX font renderer or a substitute for embedding licensed font files.
 */
(function (global) {
    'use strict';

    const FAMILY_MAP = [
        [/^(Arial|ArialMT|Arial[-_ ]?(Bold|Italic|Oblique))/i, 'Arial'],
        [/^(Helvetica|HelveticaNeue|NimbusSans)/i, 'Arial'],
        [/^(TimesNewRoman|TimesNewRomanPS|Times-Roman|NimbusRoman)/i, 'Times New Roman'],
        [/^(CourierNew|Courier|CourierNewPS|NimbusMonoPS)/i, 'Courier New'],
        [/^Calibri/i, 'Calibri'],
        [/^Cambria/i, 'Cambria'],
        [/^Verdana/i, 'Verdana'],
        [/^Tahoma/i, 'Tahoma'],
        [/^Trebuchet/i, 'Trebuchet MS'],
        [/^Georgia/i, 'Georgia'],
        [/^Symbol/i, 'Symbol'],
        [/^ZapfDingbats/i, 'serif']
    ];

    function cleanName(value) {
        return String(value || 'Arial')
            .replace(/^[A-Z]{6}\+/, '')
            .replace(/["'\\]/g, '')
            .trim() || 'Arial';
    }

    function describe(item) {
        const original = cleanName(item && (item.pdfOriginalFontName || item.font));
        const flags = Number(item && item.fontFlags) || 0;
        const inferredBold = /bold|demi|black|heavy/i.test(original) || !!(flags & 16);
        const inferredItalic = /italic|oblique/i.test(original) || !!(flags & 2);
        let family = cleanName(item && item.fontFamily);
        if (!item || !item.fontFamily) {
            const match = FAMILY_MAP.find(entry => entry[0].test(original));
            family = match ? match[1] : original.replace(/[-_ ]?(Bold|Italic|Oblique|Regular|Medium|PSMT)$/i, '');
            if (!family) family = 'Arial';
        }
        return {
            originalFontName: original,
            family,
            weight: String(item && item.fontWeight || (inferredBold ? 'bold' : 'normal')),
            style: String(item && item.fontStyle || (inferredItalic ? 'italic' : 'normal')),
            flags
        };
    }

    function canvasFont(item, pixelSize) {
        const style = describe(item || {});
        const italic = style.style === 'italic' ? 'italic ' : '';
        const weight = style.weight === 'bold' || Number(style.weight) >= 600 ? 'bold ' : '';
        return italic + weight + Math.max(1, Number(pixelSize) || 10) +
            'px "' + style.family.replace(/["\\]/g, '') + '"';
    }

    global.SafarEdgeTextStyle = {
        describe,
        canvasFont,
        cleanName
    };
})(window);
