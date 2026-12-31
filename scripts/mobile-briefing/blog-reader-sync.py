"""Upload the accepted dashboard's blog reading copies to the existing private briefing."""
import argparse, base64, concurrent.futures, datetime, hashlib, io, json, plistlib, re, subprocess, urllib.request, urllib.error
from pathlib import Path
from PIL import Image, ImageOps, ImageSequence

def digest(data):
    return hashlib.sha256(data).hexdigest()

def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()

def within(path, root):
    return path.resolve().is_relative_to(root.resolve())

def vault_root(root):
    """Support both the blog folder and a project nested one level below it."""
    for candidate in (root, root.parent):
        if candidate.name == 'blog' and candidate.parent.name == 'side':
            return candidate.parent.parent
    raise ValueError('expected a blog folder under side')


def draft_markup(path, root):
    """A long draft predates blog markup. Rewrite it as markup so it goes through the same renderer."""
    title, nodes, paragraph, photos = '', [], [], []
    def flush():
        if paragraph:
            nodes.append(f'¶ D{len(nodes)}\n'+'\n'.join(paragraph))
            paragraph.clear()
    for line in re.sub(r'<!--.*?-->', '', path.read_text(), flags=re.S).splitlines():
        line=line.strip()
        if re.match(r'^(---|#{2,} (?:.*근거|아직 모르는|빼 둔|기록 대조|내부))',line):
            break
        if not line or line.startswith(('- ','|','공개 자료로 확인한','[추정:','¶','>','¹','²','³','⁴','⁵','⁶','⁷','⁸','⁹')):
            flush()
            continue
        if line.startswith('# '):
            title=line[2:]
            continue
        if line.startswith('![['):
            flush()
            for src in re.findall(r'!\[\[([^|\]]+)',line):
                nodes.append(f'<Photo file="{len(photos)}" alt=""/>')
                photos.append((vault_root(root)/src).resolve(strict=True))
            continue
        heading=line.startswith('## ')
        line=re.sub(r'<[^>]+>|[⟦⟧¹²³⁴⁵⁶⁷⁸⁹⁰]|\*\*','',line.removeprefix('## '))
        line=re.sub(r'\[([^\]]+)\]\([^)]+\)',r'\1',line).strip()
        if heading:
            flush()
            nodes.append(f'<Heading>{line}</Heading>')
        elif line:
            paragraph.append(line)
    flush()
    if not nodes:
        raise ValueError('empty draft')
    front=dict(markup=1,title=title)
    profile=root/'templates/pangyo-reference-profile.json'
    if profile.is_file():
        front.update(referenceProfile=str(profile),style=json.loads(profile.read_text()).get('style',{}))
    head='\n'.join(k+': '+json.dumps(v,ensure_ascii=False) for k,v in front.items())
    return f'---\n{head}\n---\n\n<Bundle id="D01" name="초안">\n'+'\n\n'.join(nodes)+'\n</Bundle>\n', photos

def preview(file):
    with Image.open(file) as pic:
        pic.draft('RGB',(780,780))
        pic.thumbnail((780,1100))
        out=io.BytesIO()
        ImageOps.exif_transpose(pic).convert('RGB').save(out,'JPEG',quality=78,exif=b'')
        return 'data:image/jpeg;base64,'+base64.b64encode(out.getvalue()).decode()

def motion(file):
    """The moving version of a GIF, small enough to load after the stills. None when it does not move."""
    with Image.open(file) as pic:
        if getattr(pic,'n_frames',1) < 2:
            return None
        frames,times=[],[]
        for frame in ImageSequence.Iterator(pic):
            times.append(frame.info.get('duration') or 100)
            frame=frame.convert('RGB')
            frame.thumbnail((480,900))
            frames.append(frame)
    out=io.BytesIO()
    frames[0].save(out,'WEBP',save_all=True,append_images=frames[1:],duration=times,loop=0,quality=35,method=2)
    return 'data:image/webp;base64,'+base64.b64encode(out.getvalue()).decode()

def publication(path, root, node):
    """Every manuscript becomes the page the desktop app shows; see src/domain/blog/blog-page.ts."""
    draft = path.name == 'long.markup.md'
    text, files = draft_markup(path, root) if draft else (path.read_text(), None)
    renderer = Path(__file__).with_name('blog-preview.cjs')
    result = subprocess.run([node, renderer, path], input=text.encode(),
                            stdout=subprocess.PIPE, check=True)
    data = json.loads(result.stdout)
    html = data['html']
    if re.search(r'/(?:Users|home)/|file://|\.\./|!\[\[|side/blog/|<!--', html):
        raise ValueError('internal preview text')
    photos = []
    for index, name in enumerate(data['photos']):
        file = files[int(name)] if draft else (path.parent / data['media'] / name).resolve(strict=True)
        if not (within(file, root) or within(file, vault_root(root)/'side/reels/assets')) or file.suffix.lower() not in {'.png','.jpg','.jpeg','.gif','.webp'}:
            raise ValueError('unexpected photo')
        # Thumbnail rounding otherwise shifts every subsequent paragraph.
        with Image.open(file) as image:
            width, height = image.size
            if image.getexif().get(274) in (5, 6, 7, 8):
                width, height = height, width
        src = f'src="preview-photo:{index}"'
        html = html.replace(src, f'{src} style="aspect-ratio:{width}/{height}"')
        photos.append(('photo', file))
    return data['title'], [('publication', html), *photos]

def collect(reg,root,node='node'):
    paths={o['key']:Path(o['path']) for o in reg['objects']}
    snap=reg['snapshot']
    entries=[]
    for c in snap['contents']:
        pub=next((p for p in c.get('publications') or [] if p['channel']=='blog'),None)
        if not pub and not c.get('workflow'):
            continue
        refs=[paths[a['objectKey']] for a in snap['assets'] if a['contentId']==c['id'] and a['objectKey'] in paths]
        candidates=set()
        for ref in refs:
            if not within(ref,root):
                continue
            if ref.name in ('article.markup.md','long.markup.md') or (ref.parent==root/'content'/'게시문안' and ref.suffix=='.md' and ref.is_file() and '\nmedia:' in ref.read_text()[:3000]):
                candidates.add(ref)
            folder=ref.parent if ref.name=='brief.md' else ref
            if folder.parent==root/'research':
                candidates.update([folder/'article.markup.md',folder/'drafts/long.markup.md'])
        files=sorted((f for f in candidates if f.is_file()),key=lambda p:(p.name=='long.markup.md',str(p)))
        item=dict(id=c['id'],label=c['title'],title=c['title'],date=c['date'],published=(pub or {}).get('status')=='published',photos=0)
        if files:
            path=files[0]
            try:
                title,blocks = publication(path,root,node)
            except Exception:
                print('check',c['id'],flush=True)
                raise
            item['title']=title or c['title']
            item['photos']=sum(k=='photo' for k,v in blocks)
            fingerprint=[(k,str(v),v.stat().st_mtime_ns if k=='photo' else 0) for k,v in blocks]
            item['version']=digest(encode([2,c['id'],fingerprint]))
        entries.append((item,blocks if files else []))
    if not any(blocks for _, blocks in entries) or len({x['id'] for x,_ in entries})!=len(entries):
        raise ValueError('check blog list')
    entries.sort(key=lambda row:row[0]['date'],reverse=True)
    entries.sort(key=lambda row:(row[0]['published'],not row[1]))
    return entries

def client(origin, helper):
    if not re.fullmatch(r'https://[a-z0-9.-]+\.chatgpt\.site',origin):
        raise ValueError('invalid origin')
    plist=Path.home()/'Library/LaunchAgents/com.rosy.reels-mobile-bridge.plist'
    account=plistlib.loads(plist.read_bytes())['ProgramArguments'][-1]
    result=subprocess.run([helper,'read',account],capture_output=True)
    if result.returncode:
        raise RuntimeError('bridge credential unavailable')
    info=json.loads(result.stdout)
    if info['url'].rstrip('/')!=origin:
        raise ValueError('different site')
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args):
            return None
    def request(key='',body=None,match=None):
        if key and not re.fullmatch('[a-f0-9]{64}',key):
            raise ValueError('invalid key')
        url=origin+'/api/bridge/blog-reader'+('?key='+key if key else '')
        headers={'X-Reels-Bridge-Key':info['token'],'OAI-Sites-Authorization':'Bearer '+info['token'],'Content-Type':'application/json'}
        if match:
            headers['If-Match']=match
        req=urllib.request.Request(url,body,headers,method='PUT' if body else 'GET')
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=45) as res:
            return res.read(),res.headers.get('etag')
    return request

def synchronize(entries,request,verify=False):
    try:
        data,tag=request()
        old=json.loads(data)['items']
        if not tag:
            raise ValueError('missing index revision')
    except urllib.error.HTTPError as error:
        if error.code!=404:
            raise
        old,tag=[],'new'
    versions={i['version']:i['key'] for i in old if i.get('key')}
    def prepare(row):
        item,blocks=row
        if not blocks:
            return item
        key=versions.get(item['version'])
        if not key:
            def upload(values):
                doc=encode(dict(id=item['id'],blocks=values))
                request(digest(doc),doc)
                return digest(doc),len(doc)
            values=[]
            for kind,value in blocks:
                if kind!='photo':
                    values.append(dict(kind=kind,value=value))
                    continue
                photo=dict(kind=kind,value=preview(value))
                moving=motion(value) if value.suffix.lower()=='.gif' else None
                if moving:
                    photo['motion'],_=upload([dict(kind=kind,value=moving)])
                values.append(photo)
            key,size=upload(values)
            print(item['id'],size,flush=True)
        if verify or item['version'] not in versions:
            result,_=request(key)
            if digest(result)!=key or json.loads(result)['id']!=item['id']:
                raise ValueError('download mismatch')
        return dict(item,key=key)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as workers:
        items=list(workers.map(prepare,entries))
    if old!=items:
        request(body=encode(dict(items=items,updated=datetime.datetime.now(datetime.timezone.utc).isoformat())),match=tag)
        if json.loads(request()[0])['items']!=items:
            raise ValueError('index mismatch')
    print('cards',len(items),'articles',sum('key' in i for i in items),'photos',sum(i['photos'] for i in items),'changed',old!=items)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--root',type=Path,required=True)
    parser.add_argument('--origin',required=True)
    parser.add_argument('--helper',type=Path,required=True)
    parser.add_argument('--node', default='node')
    parser.add_argument('--verify',action='store_true')
    args=parser.parse_args()
    bridge=Path.home()/'Library/Application Support/Reels Dashboard/mobile-bridge'
    reg=json.loads((bridge/'registry.json').read_bytes())
    state=json.loads((bridge/'status.json').read_bytes())
    if state['acceptedRevision']!=reg['snapshot']['sourceRevision'] or state['siteUrl']!=args.origin:
        raise ValueError('waiting for accepted snapshot')
    synchronize(collect(reg,args.root,args.node),client(args.origin,args.helper),args.verify)
