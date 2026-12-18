const os = require('node:os');
os.userInfo = () => ({username:'test',homedir:process.cwd(),uid:-1,gid:-1,shell:null});
const Module = require('node:module');
const original = Module._load;
Module._load = function(request, parent, ...rest) {
 if (request === '@/lib/supabase') return {supabase: new Proxy({}, {get(_t,k){return global.__fakeDb[k]}})};
 if (request === 'server-only') return {};
 if (request === '@/lib/amazon-reconcile-sp-heal') return {healReconcileOrdersFromSpApi: async()=>{}};
 return original.call(this,request,parent,...rest);
};
