"""Offline exact-source read of a deterministic WordPress installable artifact."""
from pathlib import Path, PurePosixPath
import hashlib, io, json, re, stat, subprocess, sys, zipfile

def need(ok, why):
    if not ok: raise ValueError(why)

def verify(source, outer_path, metadata, checkout):
    need(re.fullmatch(r'[0-9a-f]{40}',source),'source')
    checkout=Path(checkout)
    def git(*args):return subprocess.check_output(['git','-C',str(checkout),*args],timeout=30)
    need(metadata['expired'] is False and metadata['workflow_run']['head_sha']==source,'artifact source')
    data=Path(outer_path).read_bytes();digest=hashlib.sha256(data).hexdigest()
    need(type(metadata['size_in_bytes'])is int and len(data)==metadata['size_in_bytes']<2*1024*1024
         and 'sha256:'+digest==metadata['digest'],'outer identity')
    with zipfile.ZipFile(io.BytesIO(data))as outer:
        entries=outer.infolist();need(len(entries)==2,'outer layout')
        packages=[e for e in entries if e.filename.endswith('.zip')]
        need(len(packages)==1,'single package')
        member=packages[0].filename;need('/'not in member and '\\'not in member,'outer path')
        need({e.filename for e in entries}=={member,member+'.sha256'},'checksum layout')
        need(all(0<e.file_size<2*1024*1024 for e in entries),'outer sizes')
        raw=outer.read(member);package_hash=hashlib.sha256(raw).hexdigest()
        checksum=outer.read(member+'.sha256').decode().strip().split()
        need(checksum==[package_hash,member],'declared package hash')
    base='integrations/wordpress/'
    header=git('show',source+':'+base+'accesslobby-sso.php').decode()
    match=re.search(r'^\s*\*?\s*Version:\s*(\S+)',header,re.M);need(match is not None,'version header')
    version=match.group(1);need(member=='accesslobby-sso-'+version+'.zip','package version')
    allowed={'accesslobby-sso.php','autoload.php','functions.php','uninstall.php','readme.txt','LICENSE','CHANGELOG.md'}
    folders=('src/','assets/','blocks/','vendor-prefixed/','docs/')
    tracked=git('ls-tree','-r','--name-only',source,'--',base).decode().splitlines()
    expected={p[len(base):]for p in tracked if p[len(base):]in allowed or p[len(base):].startswith(folders)}
    files=[]
    with zipfile.ZipFile(io.BytesIO(raw))as archive:
        entries=archive.infolist();names=[e.filename for e in entries]
        need(len(names)==len(set(names))==len({n.casefold()for n in names}) and len(names)==len(expected),'file counts')
        need(set(names)=={'accesslobby-sso/'+p for p in expected},'reviewed file set')
        need(sum(e.file_size for e in entries)<10*1024*1024 and archive.testzip()is None,'package integrity')
        for entry in entries:
            path=PurePosixPath(entry.filename)
            need(not path.is_absolute()and '..'not in path.parts and '\\'not in entry.filename
                 and stat.S_IFMT(entry.external_attr>>16)==stat.S_IFREG,'package member kind')
            relative=entry.filename.removeprefix('accesslobby-sso/')
            content=archive.read(entry);actual=git('show',source+':'+base+relative)
            need(content==actual,'source bytes '+relative)
            files.append({'path':base+relative,'bytes':len(content),'sha256':hashlib.sha256(content).hexdigest()})
    return {'contract':'accesslobby.round13-wordpress-package-read.v1','source':source,
        'artifactId':metadata['id'],'workflowRunId':metadata['workflow_run']['id'],
        'archiveSha256':digest,'packageSha256':package_hash,'packageFilename':member,
        'sourceFileCount':len(files),'sourceFileBytesMatched':True,'archiveLayoutSafe':True,
        'version':version,'files':files,'installed':False,'liveChanges':False}

if __name__=='__main__':
    source,archive,metadata,checkout=sys.argv[1:]
    print(json.dumps(verify(source,archive,json.loads(Path(metadata).read_text()),checkout),indent=2))
