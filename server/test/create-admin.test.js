// Kiểm thử CLI tạo/cấp quyền quản trị (scripts/create-admin.js) bằng tiến trình con thật.
// Mật khẩu đi qua stdin (không phải terminal); DB nằm trong thư mục tạm riêng của mỗi ca, không đụng server/data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuthService } from '../src/auth/service.js';

const SCRIPT = fileURLToPath(new URL('../scripts/create-admin.js', import.meta.url));
const PASSWORD = 'QuanTri2026!';

// Đóng mọi DB đã mở trong ca rồi mới xoá thư mục tạm (Windows không cho xoá file SQLite đang mở).
const openServices = new WeakMap();
function tempDataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-create-admin-'));
  const services = [];
  openServices.set(t, services);
  t.after(() => {
    for (const svc of services) svc.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return dir;
}

function run(dataDir, args, input = '') {
  const res = spawnSync(process.execPath, ['--no-warnings', SCRIPT, ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, DATA_DIR: dataDir, MODE: 'sim', AUTH_ENABLED: 'true' },
    timeout: 30_000,
  });
  return { code: res.status, out: res.stdout, err: res.stderr };
}

function openDb(t, dataDir, name = 'auth-sim.sqlite') {
  const svc = createAuthService({ file: path.join(dataDir, name), ttlS: 3600 });
  openServices.get(t).push(svc);
  return svc;
}

test('create-admin: tạo tài khoản quản trị, mật khẩu không bị in ra, đăng nhập được với role admin', async (t) => {
  const dir = tempDataDir(t);
  const res = run(dir, ['GV_Admin'], `${PASSWORD}\n${PASSWORD}\n`);
  assert.equal(res.code, 0, res.err);
  assert.match(res.out, /Đã tạo tài khoản quản trị "gv_admin"/);
  assert.match(res.out, /auth-sim\.sqlite/);
  assert.ok(!res.out.includes(PASSWORD) && !res.err.includes(PASSWORD), 'không được in mật khẩu');

  const svc = openDb(t, dir);
  const session = await svc.login('gv_admin', PASSWORD);
  assert.deepEqual(session.user, { id: 1, username: 'gv_admin', role: 'admin' });
});

test('create-admin: nhập lại không khớp hoặc mật khẩu yếu thì không tạo tài khoản', (t) => {
  const dir = tempDataDir(t);

  const mismatch = run(dir, ['gv_admin'], `${PASSWORD}\nKhacHan2026!\n`);
  assert.equal(mismatch.code, 1);
  assert.match(mismatch.err, /không khớp/);

  const weak = run(dir, ['gv_admin'], 'ngan1\nngan1\n');
  assert.equal(weak.code, 1);
  assert.match(weak.err, /10–128 ký tự/);

  const noDigit = run(dir, ['gv_admin'], 'KhongCoSoNao\nKhongCoSoNao\n');
  assert.equal(noDigit.code, 1);
  assert.match(noDigit.err, /cả chữ và số/);

  const badName = run(dir, ['ad'], `${PASSWORD}\n${PASSWORD}\n`);
  assert.equal(badName.code, 1);
  assert.match(badName.err, /3–20 ký tự/);

  const svc = openDb(t, dir);
  assert.equal(svc.findUser('gv_admin'), null);
});

test('create-admin: tài khoản đã có phải dùng --promote; --demote hạ về user; gọi lặp không đổi gì', async (t) => {
  const dir = tempDataDir(t);
  {
    const svc = createAuthService({ file: path.join(dir, 'auth-sim.sqlite'), ttlS: 3600 });
    await svc.register('gv_web', 'MatKhauWeb2026');
    svc.close();
  }

  const exists = run(dir, ['gv_web'], `${PASSWORD}\n${PASSWORD}\n`);
  assert.equal(exists.code, 1);
  assert.match(exists.err, /--promote/);

  const promote = run(dir, ['GV_WEB', '--promote']);
  assert.equal(promote.code, 0, promote.err);
  assert.match(promote.out, /thành admin/);
  assert.match(run(dir, ['gv_web', '--promote']).out, /không thay đổi gì/);

  // Mật khẩu cũ giữ nguyên, vai trò đã là admin
  let svc = createAuthService({ file: path.join(dir, 'auth-sim.sqlite'), ttlS: 3600 });
  assert.equal((await svc.login('gv_web', 'MatKhauWeb2026')).user.role, 'admin');
  svc.close();

  const demote = run(dir, ['gv_web', '--demote']);
  assert.equal(demote.code, 0, demote.err);
  svc = openDb(t, dir);
  assert.equal(svc.findUser('gv_web').role, 'user');

  const missing = run(dir, ['chua_co', '--promote']);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /Chưa có tài khoản "chua_co"/);
});

test('create-admin: --mode live ghi vào auth-live.sqlite, không đụng DB sim', async (t) => {
  const dir = tempDataDir(t);
  const res = run(dir, ['gv_live', '--mode', 'live'], `${PASSWORD}\n${PASSWORD}\n`);
  assert.equal(res.code, 0, res.err);
  assert.match(res.out, /auth-live\.sqlite/);
  assert.equal(openDb(t, dir, 'auth-live.sqlite').findUser('gv_live').role, 'admin');
  assert.equal(openDb(t, dir, 'auth-sim.sqlite').findUser('gv_live'), null);
});

test('create-admin: sai cú pháp trả mã 2, không nhận mật khẩu trên dòng lệnh', (t) => {
  const dir = tempDataDir(t);
  assert.equal(run(dir, []).code, 2);
  assert.equal(run(dir, ['a_b', 'c_d']).code, 2);
  assert.equal(run(dir, ['gv_admin', '--password', PASSWORD]).code, 2);
  assert.equal(run(dir, ['gv_admin', '--promote', '--demote']).code, 2);
  assert.equal(run(dir, ['gv_admin', '--mode', 'prod']).code, 2);
  const help = run(dir, ['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /Cách dùng/);
  assert.equal(fs.readdirSync(dir).length, 0, 'sai cú pháp thì không tạo DB');
});
