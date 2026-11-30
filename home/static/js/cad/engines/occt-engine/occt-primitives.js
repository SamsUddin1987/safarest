
/*
 * SAFAR EDGE — OCCT Primitive Factory
 * Month 2, Day 8
 *
 * Creates exact OCCT B-Rep primitive solids.
 * This module does not create Three.js display meshes.
 * All dimensions and positions use OCCT native coordinates.
 */

(function (global) {
    "use strict";

    const manager = global.SafarEdgeGeometry;

    if (!manager) {
        console.error("OCCT Primitives: Geometry manager is unavailable.");
        return;
    }

    function positive(value, name) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) {
            throw new TypeError(name + " must be a positive finite number.");
        }
        return n;
    }

    function getKernel() {
        if (!global.SafarEdgeOCCTReady) {
            throw new Error("OCCT kernel initialization has not started.");
        }
        return global.SafarEdgeOCCTReady;
    }

    function release(kernel, shape) {
        if (shape && typeof kernel.release === "function") {
            try {
                kernel.release(shape);
            } catch (_) {
                // Do not hide the original creation error.
            }
        }
    }

    async function createPrimitive(type, parameters, options) {
        options = options || {};
        parameters = parameters || {};

        const kernel = await getKernel();

        let shape;
        let definitionType = type;
        const p = {};
        let baseShape = null;

        switch (type) {
            case "box": {
                p.width = positive(parameters.width, "Box width");
                p.depth = positive(parameters.depth, "Box depth");
                p.height = positive(parameters.height, "Box height");

                baseShape = kernel.makeBox(
                    p.width,
                    p.depth,
                    p.height
                );
                break;
            }

            case "cylinder": {
                p.radius = positive(parameters.radius, "Cylinder radius");
                p.height = positive(parameters.height, "Cylinder height");

                baseShape = kernel.makeCylinder(p.radius, p.height);
                break;
            }

            case "sphere": {
                p.radius = positive(parameters.radius, "Sphere radius");

                baseShape = kernel.makeSphere(p.radius);
                break;
            }

            case "cone": {
                p.bottomRadius = positive(
                    parameters.bottomRadius,
                    "Cone bottom radius"
                );
                p.topRadius = parameters.topRadius === undefined
                    ? 0
                    : Number(parameters.topRadius);

                if (!Number.isFinite(p.topRadius) || p.topRadius < 0) {
                    throw new TypeError(
                        "Cone top radius must be zero or a positive finite number."
                    );
                }

                p.height = positive(parameters.height, "Cone height");

                if (p.bottomRadius <= 0) {
                    throw new TypeError("Cone bottom radius must be positive.");
                }

                baseShape = kernel.makeCone(
                    p.bottomRadius,
                    p.topRadius,
                    p.height
                );
                break;
            }

            case "torus": {
                p.majorRadius = positive(
                    parameters.majorRadius,
                    "Torus major radius"
                );
                p.minorRadius = positive(
                    parameters.minorRadius,
                    "Torus minor radius"
                );

                if (p.minorRadius >= p.majorRadius) {
                    throw new RangeError(
                        "Torus minor radius must be smaller than its major radius."
                    );
                }

                baseShape = kernel.makeTorus(
                    p.majorRadius,
                    p.minorRadius
                );
                break;
            }

            case "ellipsoid": {
                p.radiusX = positive(parameters.radiusX, "Ellipsoid X radius");
                p.radiusY = positive(parameters.radiusY, "Ellipsoid Y radius");
                p.radiusZ = positive(parameters.radiusZ, "Ellipsoid Z radius");

                baseShape = kernel.makeEllipsoid(
                    p.radiusX,
                    p.radiusY,
                    p.radiusZ
                );
                break;
            }

            default:
                throw new Error("Unsupported OCCT primitive: " + type);
        }

        shape = baseShape;

        try {
            const position = options.position || {};
            const x = Number(position.x || 0);
            const y = Number(position.y || 0);
            const z = Number(position.z || 0);

            if (![x, y, z].every(Number.isFinite)) {
                throw new TypeError("Primitive position must contain finite coordinates.");
            }

            if (x !== 0 || y !== 0 || z !== 0) {
                shape = kernel.translate(baseShape, x, y, z);
                if (shape !== baseShape) {
                    release(kernel, baseShape);
                    baseShape = null;
                }
            }

            if (!kernel.isSolid(shape)) {
                throw new Error("OCCT did not return a valid solid.");
            }

            const volume = Number(kernel.getVolume(shape));
            if (!Number.isFinite(volume) || volume <= 0) {
                throw new Error("OCCT returned an invalid or zero solid volume.");
            }

            const surfaceArea = Number(kernel.getSurfaceArea(shape));

            const definition = manager.createDefinition({
                type: definitionType,
                representation: "brep",
                name: options.name || (
                    type.charAt(0).toUpperCase() + type.slice(1)
                ),
                engine: "occt-wasm",
                operation: "occt-primitive-" + type,
                category: options.category || "unclassified-solid",
                parameters: Object.assign({}, p, {
                    unit: options.unit || "mm"
                }),
                transform: {
                    position: { x: x, y: y, z: z }
                }
            });

            return {
                ok: true,
                type: type,
                shape: shape,
                definition: definition,
                volume: volume,
                surfaceArea: Number.isFinite(surfaceArea)
                    ? surfaceArea
                    : null,
                isSolid: true,
                kernel: "OCCT",
                unit: options.unit || "mm"
            };

        } catch (error) {
            release(kernel, shape);
            throw error;
        }
    }

    const engine = Object.freeze({
        name: "occt-primitives",
        version: "1.0.0-day8",

        ready: async function () {
            await getKernel();
            return global.SafarEdgeOCCTStatus;
        },

        createBox: function (parameters, options) {
            return createPrimitive("box", parameters, options);
        },

        createCylinder: function (parameters, options) {
            return createPrimitive("cylinder", parameters, options);
        },

        createSphere: function (parameters, options) {
            return createPrimitive("sphere", parameters, options);
        },

        createCone: function (parameters, options) {
            return createPrimitive("cone", parameters, options);
        },

        createTorus: function (parameters, options) {
            return createPrimitive("torus", parameters, options);
        },

        createEllipsoid: function (parameters, options) {
            return createPrimitive("ellipsoid", parameters, options);
        },

        release: async function (result) {
            if (!result || !result.shape) return false;
            const kernel = await getKernel();
            release(kernel, result.shape);
            result.shape = null;
            return true;
        }
    });

    global.SafarEdgeOCCTPrimitives = engine;

})(window);
