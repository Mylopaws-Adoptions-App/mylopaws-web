// node bundle.mjs <function>            -> /home/claude/pk/dist2/<function>/ (minified; external modules stay separate files)
// node bundle.mjs <function> test       -> one readable file for tests
import {buildSync} from 'esbuild';const [,,name,test]=process.argv;const D=`/home/claude/mylopaws-web/supabase/functions/${name}`;
const ext={'shop-agent':['./keys.ts','./prompt.ts','./orders.ts','./core.ts','./tools.ts'],'shop-app':['./keys.ts','./core.ts','./mylo.ts']}[name];const entries={'shop-agent':['core','tools','orders','prompt'],'shop-app':['core','mylo']}[name];
for(const e of test?['index']:entries)buildSync({entryPoints:[`${D}/${e}.ts`],outfile:test?`/home/claude/pk/dist2/${name}.test.mjs`:`/home/claude/pk/dist2/${name}/${e}.ts`,bundle:true,format:'esm',platform:'neutral',target:'es2022',charset:'utf8',legalComments:'none',external:['jsr:*',...(test?[]:ext)],minify:!test});
