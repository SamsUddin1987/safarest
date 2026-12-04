/**
 * SAFAR EDGE CAD Render Style
 * Central display configuration for the 2D CAD viewport.
 * Three.js r128 / WebGL.
 *
 * This module intentionally uses un-tonemapped sRGB output for drafting so
 * saturated CAD colours are not compressed by photographic tone mapping.
 */
(function (global) {
    'use strict';

    const CONFIG = Object.freeze({
        version: '20261204-render-style-2',
        background: 0x151a20,
        pixelRatioCap: 2,
        toneMapping: 'none',
        outputColorSpace: 'srgb',
        antialias: true
    });

    // Keep a reference to the live renderer registered by the CAD core.
    // This allows diagnostics() to work without exposing the renderer globally.
    let activeRenderer = null;
    let activeScene = null;

    function applyRenderer(renderer, THREERef) {
        if (!renderer || !THREERef) {
            throw new Error('SAFAR EDGE Render Style: renderer and THREE are required.');
        }

        // Explicit display-pixel density: crisp on HiDPI screens, capped to
        // prevent unbounded GPU cost on very high-density displays.
        const dpr = Math.max(1, Number(global.devicePixelRatio) || 1);
        const pixelRatio = Math.min(dpr, CONFIG.pixelRatioCap);
        renderer.setPixelRatio(pixelRatio);

        // CAD colours are data, not photographic lighting. Avoid ACES/filmic
        // compression so ACI and True Color values remain vivid and predictable.
        if ('toneMapping' in renderer && THREERef.NoToneMapping !== undefined) {
            renderer.toneMapping = THREERef.NoToneMapping;
        }
        renderer.toneMappingExposure = 1;

        // Three.js r128 uses outputEncoding; newer releases use outputColorSpace.
        if ('outputColorSpace' in renderer && THREERef.SRGBColorSpace !== undefined) {
            renderer.outputColorSpace = THREERef.SRGBColorSpace;
        } else if ('outputEncoding' in renderer && THREERef.sRGBEncoding !== undefined) {
            renderer.outputEncoding = THREERef.sRGBEncoding;
        }

        if (renderer.shadowMap) renderer.shadowMap.enabled = false;

        const gl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
        let lineWidthRange = null;
        if (gl) {
            try {
                const range = gl.getParameter(gl.ALIASED_LINE_WIDTH_RANGE);
                lineWidthRange = range ? Array.from(range) : null;
            } catch (_) { /* diagnostics only */ }
        }

        activeRenderer = renderer;
        renderer.userData = renderer.userData || {};
        renderer.userData.safarEdgeRenderStyle = {
            version: CONFIG.version,
            pixelRatio,
            toneMapping: 'NoToneMapping',
            outputEncoding: 'sRGB',
            antialias: CONFIG.antialias,
            aliasedLineWidthRange: lineWidthRange
        };

        return renderer.userData.safarEdgeRenderStyle;
    }

    function applyScene(scene, THREERef, background) {
        if (!scene || !THREERef) return false;
        activeScene = scene;
        scene.background = new THREERef.Color(
            background === undefined ? CONFIG.background : background
        );
        return true;
    }

    function diagnostics(renderer) {
        // Optional renderer argument remains supported for explicit diagnostics.
        // With no argument, inspect the renderer last registered by applyRenderer().
        renderer = renderer || activeRenderer;
        if (!renderer) return { ready: false, version: CONFIG.version, reason: 'CAD renderer has not called applyRenderer() yet.' };
        const gl = typeof renderer.getContext === 'function' ? renderer.getContext() : null;
        let lineWidthRange = null;
        if (gl) {
            try {
                const range = gl.getParameter(gl.ALIASED_LINE_WIDTH_RANGE);
                lineWidthRange = range ? Array.from(range) : null;
            } catch (_) { /* diagnostics only */ }
        }
        return {
            ready: true,
            version: CONFIG.version,
            sceneRegistered: !!activeScene,
            rendererCanvasConnected: !!(renderer.domElement && renderer.domElement.isConnected),
            pixelRatio: typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : null,
            toneMapping: renderer.toneMapping,
            expectedNoToneMapping: global.THREE && global.THREE.NoToneMapping,
            outputEncoding: renderer.outputEncoding,
            outputColorSpace: renderer.outputColorSpace,
            aliasedLineWidthRange: lineWidthRange,
            note: 'WebGL LineBasicMaterial linewidth is generally limited to 1 CSS pixel; true CAD lineweights require wide-line geometry.'
        };
    }

    global.SafarEdgeRenderStyle = Object.freeze({
        version: CONFIG.version,
        config: CONFIG,
        applyRenderer,
        applyScene,
        diagnostics
    });
})(window);
