const { createHash } = require('node:crypto');
const express = require('express');
const { uuid } = require('./accounting');
const { validId } = require('./validation');

// Browsers resize and flatten photos to JPEG before sending them. Accept only
// bounded JPEG frames, never arbitrary URLs, filenames, SVGs or HTML.
function jpeg(value) {
  if (typeof value !== 'string' || value.length > 950000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const b = Buffer.from(value,'base64');
  if (b.length < 30 || b.toString('base64') !== value ||
      b.readUInt16BE(0) !== 0xffd8 || b.readUInt16BE(b.length-2) !== 0xffd9) return false;
  let frame = false;
  for (let i = 2; i + 4 < b.length;) {
    if (b[i++] !== 0xff) return false;
    const tag = b[i++], size = b.readUInt16BE(i);
    if (size < 2 || i + size >= b.length) return false;
    if (tag === 0xc0 || tag === 0xc2) {
      if (size < 8) return false;
      const height = b.readUInt16BE(i+3), width = b.readUInt16BE(i+5);
      if (!height || !width || height > 1800 || width > 1800) return false;
      frame = true;
    }
    if (tag === 0xda) return frame && i + size < b.length - 2;
    i += size;
  }
  return false;
}

module.exports = function register({app, admin, route, db, log, HttpError}) {
  const guard = (req,res,next) => {
    if (!['admin','finance'].includes(req.user.role)) throw new HttpError(403,'النشر للمدير والمسؤول المالي');
    next();
  };
  const parse = express.json({limit:'4mb'});
  const missing = () => new HttpError(404,'الخبر غير موجود');
  async function list(req,res) {
    const {kind, q = '', before} = req.query;
    if (typeof q !== 'string' || q.length > 120 || (kind && !['news','notice'].includes(kind)) ||
        (before !== undefined && !validId(before))) throw new HttpError(400,'تحقق من خيارات البحث');
    const result = await db.transaction(async sql => {
      const rows = await sql.all(
        'SELECT id,title,body,kind,created_at,updated_at,revision FROM news_posts WHERE deleted_at IS NULL' +
        (kind ? ' AND kind=?' : '') + (q ? ' AND (LOCATE(?,title)>0 OR LOCATE(?,body)>0)' : '') +
        (before ? ' AND id<?' : '') + ' ORDER BY id DESC LIMIT 13',
        [...(kind ? [kind] : []),...(q ? [q,q] : []),...(before ? [Number(before)] : [])]);
      const items = rows.slice(0,12);
      const photos = items.length ? await sql.all(
        'SELECT id,post_id FROM news_images WHERE post_id IN (' + items.map(() => '?').join(',') +
        ') ORDER BY position_no', items.map(p => p.id)) : [];
      return { items:items.map(p => ({...p,images:photos.filter(i => i.post_id === p.id).map(i => i.id)})),
        more:rows.length > items.length };
    });
    res.json(result);
  }
  route(app,'get','/api/news',list);
  route(app,'get','/api/news/images/:id',async (req,res) => {
    if (!validId(req.params.id)) throw missing();
    const photo = await db.get(
      'SELECT i.jpeg FROM news_images i JOIN news_posts p ON p.id=i.post_id WHERE i.id=? AND p.deleted_at IS NULL',
      [Number(req.params.id)]);
    if (!photo) throw missing();
    res.set('Content-Security-Policy',"default-src 'none'; sandbox");
    res.type('image/jpeg').send(Buffer.from(photo.jpeg,'base64'));
  });
  async function write(req,res) {
    const creating = req.method === 'POST', deleting = req.method === 'DELETE';
    const actor = req.user.id, b = req.body || {};
    const title = typeof b.title === 'string' ? b.title.trim() : '';
    const body = typeof b.body === 'string' ? b.body.trim() : '';
    const images = b.images ?? [];
    if (creating ? !uuid(b.request_id) : !validId(req.params.id) || !validId(b.revision))
      throw new HttpError(400,'تحقق من بيانات الخبر');
    if (!deleting) {
      if (!title || !body || title.length > 160 || body.length > 8000 || !['news','notice'].includes(b.kind))
        throw new HttpError(400,'اكتب العنوان ونص الخبر واختر نوعه');
      if (!Array.isArray(images) || images.length > 4 ||
          images.some(i => typeof i === 'number' ? creating || !validId(i) : !jpeg(i)))
        throw new HttpError(400,'تحقق من الصور. الحد الأقصى أربع صور.');
    }
    const result = await db.write(async q => {
      let id = Number(req.params.id);
      if (creating) {
        const hash = createHash('sha256').update(JSON.stringify([title,body,b.kind,images])).digest('hex');
        const insertion = await q.run("INSERT INTO news_posts(title,body,kind,created_by,updated_by,request_id,payload_hash) VALUES(?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE request_id=request_id",
          [title,body,b.kind,actor,actor,b.request_id,hash]);
        const row = await q.get('SELECT id,payload_hash,created_by,deleted_at,revision FROM news_posts WHERE request_id=? FOR UPDATE',[b.request_id]);
        if (row.created_by !== actor || row.payload_hash !== hash || row.deleted_at)
          throw new HttpError(409,'تغيّرت بيانات الطلب');
        id = row.id;
        if (!insertion.insertId) return {id};
      } else {
        const post = await q.get('SELECT title,revision FROM news_posts WHERE id=? AND deleted_at IS NULL FOR UPDATE',[id]);
        if (!post) throw missing();
        if (post.revision !== Number(b.revision)) throw new HttpError(409,'تغيّر الخبر. حدّث الصفحة قبل المتابعة.');
        if (deleting) {
          await q.run('UPDATE news_posts SET deleted_at=NOW(),updated_by=?,revision=revision+1 WHERE id=?',[actor,id]);
          await log(actor,'news_delete','حذف الخبر #'+id+' '+post.title,q);
          return {id};
        }
        await q.run('UPDATE news_posts SET title=?,body=?,kind=?,revision=revision+1,updated_at=NOW(),updated_by=? WHERE id=?',
          [title,body,b.kind,actor,id]);
      }
      const existing = creating ? [] : await q.all('SELECT id FROM news_images WHERE post_id=?',[id]);
      const kept = new Set();
      for (const pic of images) if (typeof pic === 'number') {
        if (kept.has(pic) || !existing.some(i => i.id === pic)) throw new HttpError(409,'الصورة لا تتبع لهذا الخبر');
        kept.add(pic);
      }
      if (!creating) {
        await q.run('UPDATE news_images SET position_no=position_no+10 WHERE post_id=?',[id]);
        for (const old of existing) if (!kept.has(old.id)) await q.run('DELETE FROM news_images WHERE id=?',[old.id]);
      }
      for (const [index,pic] of images.entries()) {
        if (typeof pic === 'number')
          await q.run('UPDATE news_images SET position_no=? WHERE post_id=? AND id=?',[index,id,pic]);
        else await q.run('INSERT INTO news_images(post_id,position_no,jpeg) VALUES(?,?,?)',[id,index,pic]);
      }
      await log(actor,creating?'news_add':'news_edit',(creating?'نشر ':'تعديل ')+'الخبر #'+id+' '+title,q);
      return {id};
    });
    res.status(creating?201:200).json(result);
  }
  route(admin,'post','/news',guard,parse,write);
  route(admin,'patch','/news/:id',guard,parse,write);
  route(admin,'delete','/news/:id',guard,parse,write);
};
