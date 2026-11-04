// Se mantiene este módulo por compatibilidad: ahora el pedido pasa por
// backendApi (timeout, reintentos con Retry-After, ids escapados).
const { getInstanceManifest } = require('../services/backendApi');

module.exports = { getInstanceManifest };
