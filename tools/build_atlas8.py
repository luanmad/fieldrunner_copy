import numpy as np, json, os
from PIL import Image
from scipy import ndimage

base_atlas = Image.open('assets/sprite-atlas-base.png').convert('RGBA')
bm = json.load(open('assets/sprite-atlas-base.json'))

def alpha_of(a):
    mn = a.min(axis=2); mx = a.max(axis=2)
    white = (mn >= 234) & ((mx-mn) <= 12)
    lab,_ = ndimage.label(white)
    border = set(np.unique(np.concatenate([lab[0,:],lab[-1,:],lab[:,0],lab[:,-1]]))); border.discard(0)
    bg = np.isin(lab, list(border)); fg = ~bg
    inner = (mn >= 236) & ((mx-mn) <= 10) & ~bg
    lab2, n2 = ndimage.label(inner)
    if n2:
        sizes = ndimage.sum(inner, lab2, range(1, n2+1))
        holes = [i+1 for i,s2 in enumerate(sizes) if s2 > 120]
        if holes: bg = bg | np.isin(lab2, holes); fg = ~bg
    core = ndimage.binary_erosion(fg, np.ones((3,3)), iterations=1)
    alpha = np.where(core, 1.0, np.clip((250.0-mn)/40.0, 0, 1))
    alpha[bg] = 0
    return alpha

def to_rgba(a, alpha):
    al = np.maximum(alpha[...,None], 1e-3)
    rgb = np.clip((a - (1-al)*255.0)/al, 0, 255)
    return rgb

def cut_single(path):
    a = np.asarray(Image.open(path).convert('RGB')).astype(np.int16)
    alpha = alpha_of(a); rgb = to_rgba(a, alpha)
    img = Image.fromarray(np.dstack([rgb, alpha*255]).astype(np.uint8), 'RGBA')
    bb = img.getchannel('A').point(lambda v:255 if v>28 else 0).getbbox()
    return img.crop(bb)

def cut_grid(path, rows=2, cols=2):
    """多格帧表：同组帧共用一个上下边界，保证脚底线与缩放一致"""
    a = np.asarray(Image.open(path).convert('RGB')).astype(np.int16)
    H, W = a.shape[:2]
    cells = []
    for r in range(rows):
        for c in range(cols):
            cells.append(a[r*H//rows:(r+1)*H//rows, c*W//cols:(c+1)*W//cols])
    masks, tops, bots = [], [], []
    for arr in cells:
        al = alpha_of(arr)
        ys = np.where(al.max(axis=1) > 0.2)[0]
        tops.append(ys.min() if len(ys) else 0); bots.append(ys.max() if len(ys) else arr.shape[0]-1)
        masks.append(al)
    top, bot = min(tops), max(bots)
    out = []
    for arr, al in zip(cells, masks):
        rgb = to_rgba(arr, al)
        rgba = np.dstack([rgb, al*255]).astype(np.uint8)
        sub = al > 0.12
        xs = np.where(sub.any(axis=0))[0]
        x0, x1 = (xs.min(), xs.max()) if len(xs) else (0, arr.shape[1]-1)
        out.append(Image.fromarray(rgba[top:bot+1, x0:x1+1], 'RGBA'))
    return out

def center_disc(im):
    a = np.asarray(im)[:,:,3] > 24
    ch = a.sum(axis=0)
    if not ch.any(): return im
    mx = ch.max(); cols = ch > mx*0.80
    discL, discR = int(np.argmax(cols)), int(len(cols)-1-np.argmax(cols[::-1]))
    cx = (discL + discR)/2.0
    W, H = im.size
    half = max(cx, W-cx)
    out = Image.new('RGBA', (int(round(half*2)), H), (0,0,0,0))
    out.alpha_composite(im, (int(round(half-cx)), 0))
    return out

def icon_img(path, H):
    """透明底 UI 图标：保留原有 alpha，按内容裁边后缩放到高 H"""
    im = Image.open(path).convert('RGBA')
    bb = im.getchannel('A').point(lambda v: 255 if v > 12 else 0).getbbox()
    if bb: im = im.crop(bb)
    w = max(1, int(round(im.width * H / im.height)))
    return ('img', im.resize((w, H), Image.LANCZOS))

I = lambda p, h: icon_img(p, h)

S = lambda *a: ('single',) + a
G = lambda *a: ('grid',) + a

# key: (kind, path, index, target_height[, rows, cols])
def cut_strip(path, count, target_h):
    """横排帧条：按空白列切开，取最宽的 count 段（不依赖等分）"""
    a = np.asarray(Image.open(path).convert('RGB')).astype(np.int16)
    H, W = a.shape[:2]
    al = alpha_of(a)
    occ = (al > 0.12).any(axis=0)
    segs, run = [], None
    for x in range(W):
        if occ[x] and run is None: run = x
        elif not occ[x] and run is not None:
            if x - run > W * 0.02: segs.append((run, x - 1))
            run = None
    if run is not None: segs.append((run, W - 1))
    segs.sort(key=lambda r: r[1] - r[0], reverse=True)
    segs = sorted(segs[:count])
    assert len(segs) == count, (len(segs), segs)
    rgb = to_rgba(a, al)
    rgba = np.dstack([rgb, al*255]).astype(np.uint8)
    ys = np.where((al > 0.12).any(axis=1))[0]
    top, bot = ys.min(), ys.max()
    out = []
    for x0, x1 in segs:
        cell = rgba[top:bot+1, x0:x1+1]
        out.append(Image.fromarray(cell, 'RGBA'))
    return out

def S_strip(path, idx, target_h):
    key = ('strip', path, target_h)
    if key not in cache: cache[key] = cut_strip(path, 4, target_h)
    im = cache[key][idx]
    r = target_h / im.height
    return ('img', im.resize((max(1, round(im.width * r)), target_h), Image.LANCZOS))

cache = {}

SPEC = [
    ('rider',          S('assets/gen/P61zzXnHPy.png', 0, 86)),
    ('bomber',         ('base', 'bomber', 0, 67)),
    ('runsoldier1',    G('assets/gen/emRETxUIXM.png', 0, 100)),
    ('runsoldier2',    G('assets/gen/emRETxUIXM.png', 1, 100)),
    ('runsoldier3',    G('assets/gen/emRETxUIXM.png', 2, 100)),
    ('runsoldier4',    G('assets/gen/emRETxUIXM.png', 3, 100)),
    ('runbrute1',      G('assets/gen/6CgdIziqtB.png', 0, 118)),
    ('runbrute2',      G('assets/gen/6CgdIziqtB.png', 1, 118)),
    ('runbrute3',      G('assets/gen/6CgdIziqtB.png', 2, 118)),
    ('runbrute4',      G('assets/gen/6CgdIziqtB.png', 3, 118)),
    ('mech1',          G('assets/gen/cafAXz25V4.png', 0, 128)),
    ('mech2',          G('assets/gen/cafAXz25V4.png', 1, 128)),
    ('mech3',          G('assets/gen/cafAXz25V4.png', 2, 128)),
    ('mech4',          G('assets/gen/cafAXz25V4.png', 3, 128)),
    ('soldierUp1',     G('assets/gen/0qjh2pTU5M.png', 0, 100, 1, 2)),
    ('soldierUp2',     G('assets/gen/0qjh2pTU5M.png', 1, 100, 1, 2)),
    ('soldierDown1',   G('assets/gen/tszVGvHxCp.png', 2, 100)),
    ('soldierDown2',   G('assets/gen/tszVGvHxCp.png', 3, 100)),
    ('bruteUp1',       G('assets/gen/owSUjIaSe2.png', 0, 118, 1, 2)),
    ('bruteUp2',       G('assets/gen/owSUjIaSe2.png', 1, 118, 1, 2)),
    ('bruteDown1',     G('assets/gen/45ayd5rJRp.png', 0, 118, 1, 2)),
    ('bruteDown2',     G('assets/gen/45ayd5rJRp.png', 1, 118, 1, 2)),
    ('mechUp1',        G('assets/gen/7uKq79pbFl.png', 0, 128, 1, 2)),
    ('mechUp2',        G('assets/gen/7uKq79pbFl.png', 1, 128, 1, 2)),
    ('mechDown1',      G('assets/gen/qvHmEZgAEv.png', 2, 128)),
    ('mechDown2',      G('assets/gen/qvHmEZgAEv.png', 3, 128)),
    ('motoDown',       G('assets/gen/8KUQwvgPfU.png', 2, 92)),
    ('jeep',           S('assets/gen/UHG8SI4XPm.png', 0, 80)),
    ('jeepUp',         S('assets/gen/P4Bj9kPf60.png', 0, 78)),
    ('jeepDown',       S('assets/gen/ZinpOrfhyq.png', 0, 78)),
    ('blimp',          S('assets/gen/fsoBC9Gtxy.png', 0, 118)),
    ('gatlingTop',     S('assets/gen/YprFHCqgnT.png', 0, 104)),
    ('boss',           S('assets/gen/bossSideN9rGU19Bsg.png', 0, 146)),
    ('frostTop',       S('assets/gen/frostTop2_cw.png', 0, 104)),
    ('laserTop',       S('assets/gen/laserTopFathmXBArg.png', 0, 96)),
('gatling', I('assets/gen/icons/i_gatling.png', 110)),
('goo', I('assets/gen/icons/i_goo.png', 110)),
('missile', I('assets/gen/icons/i_missile.png', 110)),
('flame', I('assets/gen/icons/i_flame.png', 110)),
('tesla', I('assets/gen/icons/i_tesla.png', 110)),
('frost', I('assets/gen/icons/i_frost.png', 110)),
('mortar', I('assets/gen/icons/i_mortar.png', 110)),
('laser', I('assets/gen/icons/i_laser.png', 110)),
('gooTop',         S('assets/gen/t4_goo.png', 0, 104)),
('missileTop',     S('assets/gen/t3_missile.png', 0, 104)),
('flameTop',       S('assets/gen/t3_flame.png', 0, 104)),
('teslaTop',       S('assets/gen/t2_qva5Ur6T4l.png', 0, 104)),
('mortarTop',      S('assets/gen/t3_mortar.png', 0, 104)),
    ('buggy',          S('assets/gen/buggy0iusiWqeUO.png', 0, 84)),
    ('shieldman1',     G('assets/gen/shieldRunZlHFwwDfql.png', 0, 108)),
    ('shieldman2',     G('assets/gen/shieldRunZlHFwwDfql.png', 1, 108)),
    ('shieldman3',     G('assets/gen/shieldRunZlHFwwDfql.png', 2, 108)),
    ('shieldman4',     G('assets/gen/shieldRunZlHFwwDfql.png', 3, 108)),
    ('shieldmanUp1',   G('assets/gen/shieldVertxpm2EtSYlX.png', 0, 104)),
    ('shieldmanUp2',   G('assets/gen/shieldVertxpm2EtSYlX.png', 1, 104)),
    ('shieldmanDown1', G('assets/gen/shieldVertxpm2EtSYlX.png', 2, 104)),
    ('shieldmanDown2', G('assets/gen/shieldVertxpm2EtSYlX.png', 3, 104)),
    ('medic1',         G('assets/gen/medicRun8g7nP6keIk.png', 0, 104)),
    ('medic2',         G('assets/gen/medicRun8g7nP6keIk.png', 1, 104)),
    ('medic3',         G('assets/gen/medicRun8g7nP6keIk.png', 2, 104)),
    ('medic4',         G('assets/gen/medicRun8g7nP6keIk.png', 3, 104)),
    ('medicUp1',       G('assets/gen/medicVertcxr8tbX7ed.png', 0, 100)),
    ('medicUp2',       G('assets/gen/medicVertcxr8tbX7ed.png', 1, 100)),
    ('medicDown1',     G('assets/gen/medicVertcxr8tbX7ed.png', 2, 100)),
    ('medicDown2',     G('assets/gen/medicVertcxr8tbX7ed.png', 3, 100)),
    ('moto1',          S_strip('assets/gen/motoStrip8fslYH5HMQ.png', 0, 76)),
    ('moto2',          S_strip('assets/gen/motoStrip8fslYH5HMQ.png', 1, 76)),
    ('moto3',          S_strip('assets/gen/motoStrip8fslYH5HMQ.png', 2, 76)),
    ('moto4',          S_strip('assets/gen/motoStrip8fslYH5HMQ.png', 3, 76)),
    ('jeep1',          S_strip('assets/gen/jeepStripgWSUytAhwt.png', 0, 74)),
    ('jeep2',          S_strip('assets/gen/jeepStripgWSUytAhwt.png', 1, 74)),
    ('jeep3',          S_strip('assets/gen/jeepStripgWSUytAhwt.png', 2, 74)),
    ('jeep4',          S_strip('assets/gen/jeepStripgWSUytAhwt.png', 3, 74)),
    ('buggy1',         G('assets/gen/empRun5nGqT7Tb.png', 0, 82)),
    ('buggy2',         G('assets/gen/empRun5nGqT7Tb.png', 1, 82)),
    ('buggy3',         G('assets/gen/empRun5nGqT7Tb.png', 2, 82)),
    ('buggy4',         G('assets/gen/empRun5nGqT7Tb.png', 3, 82)),
    ('heli1',          G('assets/gen/heliRun1loh8hpcwg.png', 0, 62)),
    ('heli2',          G('assets/gen/heliRun1loh8hpcwg.png', 1, 62)),
    ('heli3',          G('assets/gen/heliRun1loh8hpcwg.png', 2, 62)),
    ('heli4',          G('assets/gen/heliRun1loh8hpcwg.png', 3, 62)),
    ('blimp1',         G('assets/gen/blimpRunwu93a9ap5K.png', 0, 100)),
    ('blimp2',         G('assets/gen/blimpRunwu93a9ap5K.png', 1, 100)),
    ('blimp3',         G('assets/gen/blimpRunwu93a9ap5K.png', 2, 100)),
    ('blimp4',         G('assets/gen/blimpRunwu93a9ap5K.png', 3, 100)),
    ('bossUp1',        G('assets/gen/bossVertpcEzPLV5lY.png', 0, 150)),
    ('bossUp2',        G('assets/gen/bossVertpcEzPLV5lY.png', 1, 150)),
    ('bossDown1',      G('assets/gen/bossVertpcEzPLV5lY.png', 2, 150)),
    ('bossDown2',      G('assets/gen/bossVertpcEzPLV5lY.png', 3, 150)),
    ('tank',           S('assets/gen/tankSideNCpQ546hhT.png', 0, 104)),
    ('tankUp',         S('assets/gen/tankUpOXgkvlFljQ.png', 0, 100)),
    ('tankDown',       S('assets/gen/tankDownDKNaXbtJBe.png', 0, 106)),
]
# 摩托上行用现成后视格（8KUQwvgPfU 左上）
SPEC.insert(SPEC.index(('motoDown', G('assets/gen/8KUQwvgPfU.png', 2, 92))),
            ('motoUp', G('assets/gen/8KUQwvgPfU.png', 0, 92)))


items = []
for key, spec in SPEC:
    kind = spec[0]
    if kind == 'img':
        items.append((key, spec[1])); continue
    if kind == 'base':
        _, bk, _, target = spec
        m = bm[bk]
        im = base_atlas.crop((m['x'], m['y'], m['x']+m['w'], m['y']+m['h']))
    elif kind == 'single':
        _, path, idx, target = spec[0], spec[1], spec[2], spec[3]
        im = cut_single(path)
        if key in ('gatlingTop','frostTop','laserTop'): im = center_disc(im)
    else:
        _, path, idx, target = spec[0], spec[1], spec[2], spec[3]
        rows = spec[4] if len(spec) > 4 else 2
        cols = spec[5] if len(spec) > 5 else 2
        ck = (path, rows, cols)
        if ck not in cache: cache[ck] = cut_grid(path, rows, cols)
        im = cache[ck][idx]
    r = target/im.height
    im = im.resize((max(1, round(im.width*r)), max(1, round(im.height*r))), Image.LANCZOS)
    items.append((key, im))

CELL, COLS = 236, 5
rows = (len(items)+COLS-1)//COLS
atlas = Image.new('RGBA', (CELL*COLS, CELL*rows), (0,0,0,0))
meta = {}
for i,(k,im) in enumerate(items):
    assert im.width <= CELL and im.height <= CELL, (k, im.size)
    x = (i%COLS)*CELL + (CELL-im.width)//2
    y = (i//COLS)*CELL + (CELL-im.height)//2
    atlas.alpha_composite(im, (x,y))
    meta[k] = {'x':x,'y':y,'w':im.width,'h':im.height}
atlas.save('assets/sprite-atlas.png')
json.dump(meta, open('assets/sprite-atlas.json','w'), indent=1)
print('atlas', atlas.size, os.path.getsize('assets/sprite-atlas.png'), len(meta))
bg = Image.new('RGBA', atlas.size, (72,104,58,255)); bg.alpha_composite(atlas)
bg.convert('RGB').save('/tmp/atlas8.png')