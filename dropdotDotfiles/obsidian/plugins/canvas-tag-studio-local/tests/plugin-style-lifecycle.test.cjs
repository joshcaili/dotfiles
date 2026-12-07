const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const {registerTagStudioStyles}=require('../src/plugin/register-styles.js');
test('reload removes stale plugin CSS, unload cleans its own sheet, and old cleanup leaves a newer sheet intact',()=>{
  const dom=new JSDOM('<head><style id="other">p{color:red}</style><style id="tagstudio-draggable-styles"></style><style id="tagstudio-draggable-styles"></style></head>');
  try{
    const {document}=dom.window;
    const load=()=>{let cleanup;require('./helpers/load-source.cjs').loadSource('src/plugin/register-styles.js',{globals:{document}}).registerTagStudioStyles({register(fn){cleanup=fn;}});return cleanup;};
    const a=load();assert.equal(document.querySelectorAll('#tagstudio-draggable-styles').length,1);
    const b=load(),latest=document.getElementById('tagstudio-draggable-styles');
    a();assert.equal(document.getElementById('tagstudio-draggable-styles'),latest);
    b();assert.equal(document.querySelectorAll('#tagstudio-draggable-styles').length,0);
    assert.ok(document.getElementById('other'));
    for(let i=0;i<3;i++){const dispose=load();assert.equal(document.querySelectorAll('#tagstudio-draggable-styles').length,1);dispose();}
  }finally{dom.window.close();}
});
