"""Upload the accepted dashboard's blog reading copies to the existing private briefing."""
import argparse, base64, concurrent.futures, datetime, hashlib, io, json, plistlib, re, subprocess, urllib.request, urllib.error
from pathlib import Path
from PIL import Image, ImageOps

def digest(data):
    return hashlib.sha256(data).hexdigest()

def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()

def within(path, root):
    return path.resolve().is_relative_to(root.resolve())

def parse(path, root):
    text = path.read_text()
    article = path.name != 'long.markup.md'
    title, blocks, paragraph = '', [], []
    media = path.parent
    if text.startswith('---\n'):
        _, front, text = text.split('---\n', 2)
        title = re.search(r'(?m)^title: *(.*)', front)[1].strip('"\' ')
        match = re.search(r'(?m)^media: *(.*)', front)
        if match:
            media /= match[1].strip('"\' ')
    text = re.sub(r'<!--.*?-->', '', text, flags=re.S)
    def flush():
        if paragraph:
            blocks.append(('text','\n'.join(paragraph)))
            paragraph.clear()
    def image(file):
        if not (within(file,root) or within(file,root.parents[2]/'side/reels/assets')) or file.suffix.lower() not in {'.png','.jpg','.jpeg','.gif','.webp'}:
            raise ValueError('unexpected image reference',file)
        blocks.append(('photo',file.resolve(strict=True)))
    for line in text.splitlines():
        line=line.strip()
        if not article and re.match(r'^(---|#{2,} (?:.*근거|아직 모르는|빼 둔|기록 대조|내부))',line):
            break
        if not article and line.startswith(('- ','|','공개 자료로 확인한','[추정:')):
            flush()
            continue
        if not line or line.startswith(('¶','>','¹','²','³','⁴','⁵','⁶','⁷','⁸','⁹')):
            flush()
            continue
        if line.startswith('# '):
            title=line[2:]
            continue
        if line.startswith(('## ','<Heading>')):
            flush()
            line=line.removeprefix('## ').replace('<Heading>','').replace('</Heading>','')
            blocks.append(('heading',line))
            continue
        if line.startswith(('![[','<Photo ','<Collage ','<Video ','<Banner ')):
            flush()
            if line.startswith('![['):
                for src in re.findall(r'!\[\[([^|\]]+)',line):
                    image(root.parents[2]/src)
            else:
                for src in re.findall(r'\b(?:files?|poster)="([^"]+)"',line):
                    for f in re.split(r'\s+·\s+',src):
                        if not f.lower().endswith(('.mov','.mp4')):
                            image(media/f)
            continue
        line=re.sub(r'<[^>]+>|[⟦⟧¹²³⁴⁵⁶⁷⁸⁹⁰]|\*\*','',line)
        line=re.sub(r'\[([^\]]+)\]\([^)]+\)',r'\1',line).strip()
        if line:
            paragraph.append(line)
    flush()
    if not blocks or re.search(r'/(?:Users|home)/|file://|\.\./|!\[\[|side/blog/|<!--',title+' '.join(v for k,v in blocks if k!='photo')):
        raise ValueError('empty or internal text')
    return title,blocks

def preview(file):
    with Image.open(file) as pic:
        pic.draft('RGB',(780,780))
        pic.thumbnail((780,1100))
        out=io.BytesIO()
        ImageOps.exif_transpose(pic).convert('RGB').save(out,'JPEG',quality=78,exif=b'')
        return 'data:image/jpeg;base64,'+base64.b64encode(out.getvalue()).decode()

def publication(path, root, layout, node):
    if not within(layout, root):
        raise ValueError('unexpected layout')
    renderer = Path(__file__).with_name('blog-preview.cjs')
    result = subprocess.run([node, renderer, layout], input=path.read_bytes(),
                            stdout=subprocess.PIPE, check=True)
    data = json.loads(result.stdout)
    def font(match):
        file = layout.parent / match[1].strip('"\' ')
        if not within(file, root) or file.suffix.lower() != '.woff2':
            raise ValueError('unexpected font')
        return 'url(data:font/woff2;base64,' + base64.b64encode(file.read_bytes()).decode() + ')'
    html = re.sub(r'url\(([^)]+)\)', font, data['html'])
    if re.search(r'/(?:Users|home)/|file://|\.\./|!\[\[|side/blog/|<!--', html):
        raise ValueError('internal preview text')
    photos = []
    for index, name in enumerate(data['photos']):
        file = (path.parent / data['media'] / name).resolve(strict=True)
        if not (within(file, root) or within(file, root.parents[2]/'side/reels/assets')) or file.suffix.lower() not in {'.png','.jpg','.jpeg','.gif','.webp'}:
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

def collect(reg,root,node='node',preview_ids=()):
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
                layout = path.parent / 'publishing/smarteditor-draft-layout.html'
                if c['id'] in preview_ids:
                    if path.name != 'article.markup.md' or not layout.is_file():
                        raise ValueError('publication layout required')
                    title,blocks = publication(path,root,layout,node)
                else:
                    title,blocks=parse(path,root)
            except Exception:
                print('check',c['id'],flush=True)
                raise
            item['title']=title or c['title']
            item['photos']=sum(k=='photo' for k,v in blocks)
            fingerprint=[(k,str(v),v.stat().st_mtime_ns if k=='photo' else 0) for k,v in blocks]
            item['version']=digest(encode([1,c['id'],fingerprint]))
        entries.append((item,blocks if files else []))
    if set(preview_ids) - {i['id'] for i,b in entries if b and b[0][0]=='publication'}:
        raise ValueError('missing preview card')
    if not entries or len({x['id'] for x,_ in entries})!=len(entries):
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
            doc=encode(dict(id=item['id'],blocks=[dict(kind=k,value=preview(v) if k=='photo' else v) for k,v in blocks]))
            key=digest(doc)
            request(key,doc)
            print(item['id'],len(doc),flush=True)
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
    parser.add_argument('--preview-id', action='append', default=[])
    parser.add_argument('--node', default='node')
    parser.add_argument('--verify',action='store_true')
    args=parser.parse_args()
    bridge=Path.home()/'Library/Application Support/Reels Dashboard/mobile-bridge'
    reg=json.loads((bridge/'registry.json').read_bytes())
    state=json.loads((bridge/'status.json').read_bytes())
    if state['acceptedRevision']!=reg['snapshot']['sourceRevision'] or state['siteUrl']!=args.origin:
        raise ValueError('waiting for accepted snapshot')
    synchronize(collect(reg,args.root,args.node,args.preview_id),client(args.origin,args.helper),args.verify)
