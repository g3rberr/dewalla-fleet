"""Bundle the dependency-free Worker and a browser-only, read-only report parser."""
from pathlib import Path
import re,subprocess
root=Path(__file__).resolve().parents[1]
src=root/'source'/'server'
dest=root/'dist'
dest.joinpath('server').mkdir(parents=True,exist_ok=True)
def join(name, names, browser=False):
    code=(src/(name+'.mjs')).read_text()
    if name=='fuel' and browser:
        code=code.split('function portalURL(')[0]
        code=re.sub(r"^const (?:BASE|REPORT) = .*?;\n","",code,flags=re.M)
    code=re.sub('^import .*?;\n','',code,flags=re.M)
    if name=='worker':return code.replace('export function','function')
    code=code.replace('export ','')
    return 'const {'+names+'}=(()=>{\n'+code+'\nreturn {'+names+'}})();\n'
def write(path,body):
    path.write_text(body)
    subprocess.run(['node','--check',str(path)],check=True)
write(dest/'server'/'index.js',join('gps','makeGPS')+join('session','sessionCache')+
      join('month','collectMonth,monthFile,recentMonth,dutyReport')+join('workbook','workbookRows')+join('fuel','fuel')+
      join('crew','crewRequest,fleetAccess,prepareDrivers')+join('access','fleetActor,accessRequest,readJSON,localPost')+
      join('fuelstore','saveFuel,readFuel,forgetFuel')+join('release','releaseRequest')+join('worker',''))
write(root/'source'/'stage'/'report-worker.js',join('workbook','workbookRows')+
      join('fuel','parseReport,parseWorkbook',True)+r'''
self.onmessage=async({data:file})=>{
  try{
    if(file.size>5*1024*1024)throw Error('LUKOIL_SIZE');
    const report=/\.xlsx$/i.test(file.name)?await parseWorkbook(await file.arrayBuffer()):parseReport(await file.text());
    self.postMessage({report});
  }catch(e){self.postMessage({error:e.message==='LUKOIL_SIZE'?e.message:'LUKOIL_FORMAT'})}
};
''')
