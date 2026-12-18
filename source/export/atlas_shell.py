"""Bundle the new UI in the existing authenticated document and portable build."""
def shell(folder,pages,panel):
    atlas=folder/'atlas'
    css='\n'.join(path.read_text(encoding="utf-8") for path in sorted(atlas.glob('*.css')))
    order=['icons','metrics','finance','controls','schedule','receipt-evidence','fuel','reports','odometer','driver','shifts','map','journey','dashboard','access','app']
    js='\n;'.join((atlas/(name+'.js')).read_text(encoding='utf8') for name in order)
    assert '</script' not in js.lower() and '</style' not in css.lower()
    # Save the existing loader as a callable before its early return. The
    # standard removal of the guard on subsequent builds still leaves a
    # self-invoking loader for offline HTML. Install the name only once.
    opening='(function(){\n  "use strict";\n  const packed='
    named='(window.runClassic=function(){\n  "use strict";\n  const packed='
    for name,page in pages.items():
        page=page.replace(opening,named,1)
        assert page.count(named)==1, name
        pages[name]=page.replace("  const packed=","  if(window.dewallaAtlas)return;\n  const packed=",1)
    # Load only the public van artwork up front. Owner-only source listeners,
    # location preferences and cached map state wait for the authenticated role.
    geometry=(folder/'vehicle.js').read_text(encoding="utf-8").split('// End of shared van drawings.')[0]
    painter=(folder/'live'/'portraits.js').read_text(encoding='utf-8').replace('/*@@GEOMETRY@@*/',geometry)
    markup,code=panel.rsplit('<script>',1)
    assert code.count(painter)==1 and code.rstrip().endswith('</script>')
    code=code.rsplit('</script>',1)[0].replace(painter,'')
    panel=(markup+'<script>\n'+painter+'\n;window.startAtlasSources=()=>{\n'
           +'window.startAtlasSources=null;\n'+code
           +'\n};if(!window.dewallaAtlas)window.startAtlasSources();\n</script>')
    prefix='''<script>
window.dewallaAtlas=true;
if(window.dewallaAtlas){
  document.documentElement.classList.add("atlas");
  try{document.documentElement.classList.toggle("light",localStorage.getItem("dewalla-fleet-theme")==="light")}catch{}
}
</script>
<main id="atlas" hidden><div class="a-loading" role="status" aria-label="Загрузка Dewalla Fleet"><div class="auth-sign"><img src="/dewalla.svg" width="108" height="108" alt="" fetchpriority="high"><div class="auth-brand">Dewalla<span>Fleet</span></div></div></div></main>
<script>if(window.dewallaAtlas)document.getElementById("atlas").hidden=false;else document.getElementById("atlas").remove()</script>'''
    return prefix+panel+'<style>'+css+'</style><script>if(window.dewallaAtlas){\n'+js+'\n}</script>'
