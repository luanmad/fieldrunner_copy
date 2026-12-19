/* 邮箱打码（v1.0.65）
   只留开头 3 位时，luanmad_a@163.com / luanmad_b@163.com / luanmad_okppt@163.com
   全显示成 lua***@163.com，分不清是哪个邮箱。
   新规则：
     · 本地名（@ 前面）超过 8 位 → 开头 4 位 + **** + 末尾 4 位，如 luan****kppt@163.com
     · 本地名不足 / 刚好 8 位 → 中间固定 4 个星，头尾各自留一位到两位，如 ok****k@163.com
   域名原样保留（域名不涉及隐私，且同站多邮箱时正好用来区分）。 */
function maskMail(addr) {
  const s = String(addr == null ? '' : addr).trim();
  const at = s.lastIndexOf('@');
  if (at <= 0) return s;
  const u = s.slice(0, at);
  const d = s.slice(at);
  if (u.length > 8) return u.slice(0, 4) + '****' + u.slice(-4) + d;
  if (u.length <= 2) return u.slice(0, 1) + '****' + d;
  const head = u.length >= 4 ? 2 : 1;
  const tail = u.length - head >= 2 ? 2 : u.length - head;
  return u.slice(0, head) + '****' + (tail > 0 ? u.slice(-tail) : '') + d;
}

module.exports = { maskMail };

if (require.main === module) {
  for (const m of ['luanmad_okppt@163.com', 'luanmad_a@163.com', 'luanmad_b@163.com',
    'luanmad1@163.com', 'okokok@163.com', 'ok@163.com', 'lu@163.com', 'a@x.cn', 'bad-string']) {
    console.log(m.padEnd(24), '->', maskMail(m));
  }
}