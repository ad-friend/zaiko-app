const os = require('node:os');
os.userInfo = () => ({username:'test',homedir:process.cwd(),uid:-1,gid:-1,shell:null});
const Module = require('node:module');
const original = Module._load;
Module._load = function(request, parent, ...rest) { if (request === '@/lib/supabase') return {supabase: {}}; return original.call(this,request,parent,...rest); };
