// A bundled, same-origin processor avoids the dependency's dynamic Blob fallback.
import createNode from 'signalsmith-processor-source'

// Keep the registration module in the worker bundle despite the dependency's
// package-wide sideEffects:false declaration.
// The module returns an object in AudioWorklet scope and a factory on the main thread.
if (!createNode) throw new Error('Time Compress/Expand processor is unavailable.')
