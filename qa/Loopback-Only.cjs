'use strict';
const net=require('node:net');
const proto=net.Socket.prototype, connect=proto.connect;
proto.connect=function(...args){
 const input=Array.isArray(args[0])?args[0][0]:args[0];
 const host=(typeof input==='object'&&input!==null)?input.host:args[1];
 if(host!=='127.0.0.1'&&host!=='::1')throw Error('ROUND_PRECHECK_LOOPBACK_ONLY');
 return connect.apply(this,args);
};
