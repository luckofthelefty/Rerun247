// The first port from the wanted one up that nothing on this PC is listening on.
const net = require('node:net');

function isFree(port, host = '0.0.0.0') {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, host);
  });
}

async function freePort(wanted = 8780, tries = 20) {
  for (let port = wanted; port < wanted + tries; port += 1) {
    // Both ways of listening are asked: Windows lets one program take a port on every
    // address while another already holds it on one.
    if ((await isFree(port, '127.0.0.1')) && (await isFree(port, '0.0.0.0'))) return port;
  }
  throw new Error(`No free port from ${wanted} to ${wanted + tries - 1}.`);
}

module.exports = { freePort, isFree };
