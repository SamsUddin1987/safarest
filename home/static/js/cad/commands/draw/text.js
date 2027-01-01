
/**
 * SAFAR EDGE CAD
 * Independent TEXT Command
 *
 * Features:
 * - Insertion point
 * - Text entry
 * - Canvas texture
 * - Three.js sprite creation
 * - Single-line TEXT and current MTEXT compatibility
 */

(function (global) {
    'use strict';

    const CAD = global.CAD;
    const THREE = global.THREE;

    if (!CAD || !THREE) {
        throw new Error('TEXT: CAD Registry or Three.js unavailable.');
    }

    function createTextEntity(point, textValue, context) {

        const canvas = document.createElement('canvas');

        canvas.width = 2048;
        canvas.height = 512;

        const ctx = canvas.getContext('2d');

        ctx.clearRect(0, 0, canvas.width, canvas.height);

        ctx.fillStyle = '#00ffcc';
        ctx.font = 'bold 192px Consolas, monospace';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(textValue, 80, 336);

        const texture = new THREE.CanvasTexture(canvas);

        texture.colorSpace = THREE.SRGBColorSpace;
        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.generateMipmaps = true;
        texture.anisotropy = renderer?.capabilities?.getMaxAnisotropy?.() || 1;
        texture.needsUpdate = true;

        const spriteMaterial = new THREE.SpriteMaterial({
            map: texture,
            color: 0xffffff,
            transparent: true,
            opacity: 1,
            depthTest: false,
            depthWrite: false,
            toneMapped: false
        });

        const sprite = new THREE.Sprite(spriteMaterial);

        sprite.position.set(
            point.x,
            point.y,
            0
        );

        sprite.scale.set(20, 5, 1);

        sprite.userData = {
            type: 'text',
            text: textValue,
            originalColor: 0x00ffcc
        };

        context.addEntity(sprite);

        // Keep CAD text visible above drawing geometry.
        sprite.material.color.setHex(0xffffff);
        sprite.material.opacity = 1;
        sprite.material.depthTest = false;
        sprite.material.depthWrite = false;
        sprite.material.toneMapped = false;
        sprite.material.needsUpdate = true;

        sprite.renderOrder = 1000;
        sprite.visible = true;

        sprite.updateMatrix();
        sprite.updateMatrixWorld(true);

        return sprite;
    }

    function onClick(point, context) {

        const input = global.prompt(
            'Enter CAD Text Value:',
            'SafarEdge CAD'
        );

        if (input) {
            createTextEntity(point, input, context);
        }

        // Keep TEXT command active
        context.setTool('text');
    }

    CAD.registerTool('text', {
        onClick: onClick
    });

    CAD.registerCommand({
        name: 'TEXT',
        aliases: ['DT', 'DTEXT'],
        desc: 'Place single-line text',
        category: 'draw',

        execute(context) {
            context.setTool('text');
        }
    });

    CAD.registerCommand({
        name: 'MTEXT',
        aliases: ['T', 'MT'],
        desc: 'Text (currently placed as single-line text)',
        category: 'draw',

        execute(context) {
            context.setTool('text');
        }
    });

})(window);
