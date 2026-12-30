import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';

net.Socket.prototype.connect = function () {
  throw new Error('Outbound network disabled in compatibility fixture');
};
syncBuiltinESMExports();
