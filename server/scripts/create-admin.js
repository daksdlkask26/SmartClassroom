#!/usr/bin/env node
// Tạo hoặc cấp quyền tài khoản quản trị (ID 8). Chạy trực tiếp trên máy chủ, không có API HTTP tương ứng,
// nên người dùng web không thể tự nâng quyền.
//
//   npm run admin -- <tên>              tạo tài khoản admin mới, nhập mật khẩu ẩn hai lần
//   npm run admin -- <tên> --promote    cấp quyền admin cho tài khoản đã đăng ký qua web
//   npm run admin -- <tên> --demote     hạ về tài khoản thường
//   thêm --mode live|sim                chọn DB (mặc định theo MODE trong server/.env)
//
// Mật khẩu chỉ nhập tương tác (hoặc qua stdin khi chạy tự động), không nhận trên dòng lệnh để không lọt vào
// lịch sử shell. Script không in mật khẩu ra đâu cả.
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import {
  validateRegisterPassword,
  validateUsername,
} from '../../frontend/js/core/auth-rules.js';
import { AuthError, authDbFile, createAuthService } from '../src/auth/service.js';
import { loadConfig, loadEnvFile } from '../src/config.js';

const USAGE = `Cách dùng:
  npm run admin -- <tên>              tạo tài khoản quản trị mới (nhập mật khẩu ẩn)
  npm run admin -- <tên> --promote    cấp quyền quản trị cho tài khoản đã có
  npm run admin -- <tên> --demote     hạ tài khoản quản trị về tài khoản thường
Tuỳ chọn:
  --mode live|sim                     chọn DB tài khoản (mặc định theo MODE trong server/.env)
  -h, --help                          xem hướng dẫn này`;

const REASON_TEXT = {
  USERNAME_REQUIRED: 'Chưa nhập tên đăng nhập.',
  USERNAME_LENGTH: 'Tên đăng nhập phải dài 3–20 ký tự.',
  USERNAME_CHARS: 'Tên đăng nhập chỉ gồm chữ thường a-z, số 0-9 và dấu _.',
  PASSWORD_REQUIRED: 'Chưa nhập mật khẩu.',
  PASSWORD_LENGTH: 'Mật khẩu phải dài 10–128 ký tự.',
  PASSWORD_COMPLEXITY: 'Mật khẩu phải có cả chữ và số.',
  PASSWORD_SAME_AS_USERNAME: 'Mật khẩu phải khác tên đăng nhập.',
};

class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Đọc từng dòng từ stdin khi không phải terminal (chạy qua pipe hoặc kiểm thử). */
function createLineReader(input) {
  const rl = readline.createInterface({ input, terminal: false, crlfDelay: Infinity });
  const lines = [];
  const waiters = [];
  let ended = false;
  rl.on('line', (line) => (waiters.length ? waiters.shift()(line) : lines.push(line)));
  rl.on('close', () => {
    ended = true;
    while (waiters.length) waiters.shift()(null);
  });
  return {
    next: () => {
      if (lines.length) return Promise.resolve(lines.shift());
      if (ended) return Promise.resolve(null);
      return new Promise((resolve) => waiters.push(resolve));
    },
    close: () => rl.close(),
  };
}

/** Hỏi mật khẩu trên terminal mà không hiện ký tự gõ vào. Ctrl+C để huỷ. */
function promptHidden(question) {
  const { stdin, stdout } = process;
  return new Promise((resolve, reject) => {
    let buf = '';
    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
    };
    const onData = (chunk) => {
      if (chunk.startsWith('\u001b')) return; // phím mũi tên, F1…: bỏ qua cả chuỗi điều khiển
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          resolve(buf);
          return;
        }
        if (ch === '\u0003' || (ch === '\u0004' && buf.length === 0)) {
          cleanup();
          reject(new CliError('Đã huỷ, không thay đổi gì.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          buf = Array.from(buf).slice(0, -1).join('');
          continue;
        }
        if (ch < ' ') continue;
        buf += ch;
      }
    };
    stdout.write(question);
    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

function makePrompter() {
  if (process.stdin.isTTY) return { ask: promptHidden, close() {} };
  const reader = createLineReader(process.stdin);
  return {
    async ask(question) {
      process.stdout.write(question);
      const line = await reader.next();
      process.stdout.write('\n');
      if (line === null) throw new CliError('Không đọc được mật khẩu từ stdin.');
      return line;
    },
    close: () => reader.close(),
  };
}

function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        mode: { type: 'string' },
        promote: { type: 'boolean', default: false },
        demote: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    throw new CliError(`${err.message}\n\n${USAGE}`, 2);
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new CliError(`Cần đúng một tên đăng nhập.\n\n${USAGE}`, 2);
  if (values.promote && values.demote) throw new CliError('Chỉ dùng một trong --promote hoặc --demote.', 2);
  if (values.mode !== undefined && !['sim', 'live'].includes(values.mode)) {
    throw new CliError('--mode chỉ nhận live hoặc sim.', 2);
  }
  return {
    username: positionals[0],
    mode: values.mode,
    action: values.promote ? 'promote' : values.demote ? 'demote' : 'create',
  };
}

async function createAccount(svc, username) {
  const u = validateUsername(username);
  if (!u.ok) throw new CliError(REASON_TEXT[u.code] ?? 'Tên đăng nhập không hợp lệ.');

  const existing = svc.findUser(u.normalized);
  if (existing) {
    const hint = existing.role === 'admin'
      ? 'Tài khoản này đã là quản trị viên.'
      : 'Thêm --promote để cấp quyền quản trị cho tài khoản này.';
    throw new CliError(`Đã có tài khoản "${existing.username}" (vai trò ${existing.role}). ${hint}`);
  }

  const prompter = makePrompter();
  try {
    console.log(`Tạo tài khoản quản trị "${u.normalized}". Mật khẩu 10–128 ký tự, có cả chữ và số, khác tên đăng nhập.`);
    const password = await prompter.ask('Mật khẩu: ');
    const p = validateRegisterPassword(password, u.normalized);
    if (!p.ok) throw new CliError(REASON_TEXT[p.code] ?? 'Mật khẩu chưa đạt quy tắc.');
    const confirm = await prompter.ask('Nhập lại mật khẩu: ');
    if (confirm !== password) throw new CliError('Hai lần nhập mật khẩu không khớp, chưa tạo tài khoản.');

    try {
      return await svc.createAdmin(u.normalized, password);
    } catch (err) {
      if (err instanceof AuthError) throw new CliError(REASON_TEXT[err.detail?.reason] ?? err.message);
      throw err;
    }
  } finally {
    prompter.close();
  }
}

function changeRole(svc, username, role) {
  const user = svc.findUser(username);
  if (!user) {
    throw new CliError(`Chưa có tài khoản "${username}". Đăng ký trên web trước, hoặc bỏ --${role === 'admin' ? 'promote' : 'demote'} để tạo tài khoản quản trị mới.`);
  }
  if (user.role === role) return { user, changed: false };
  return { user: svc.setRole(user.username, role), changed: true };
}

async function main() {
  const cli = parseCli(process.argv.slice(2));
  if (cli.help) {
    console.log(USAGE);
    return;
  }

  loadEnvFile();
  const config = loadConfig();
  const mode = cli.mode ?? config.mode;
  const file = authDbFile({ dataDir: config.dataDir, mode });
  const svc = createAuthService({ file, ttlS: config.authSessionTtlS });
  try {
    console.log(`DB tài khoản (chế độ ${mode}): ${file}`);
    if (cli.action === 'create') {
      const user = await createAccount(svc, cli.username);
      console.log(`Đã tạo tài khoản quản trị "${user.username}".`);
    } else {
      const role = cli.action === 'promote' ? 'admin' : 'user';
      const { user, changed } = changeRole(svc, cli.username, role);
      console.log(changed
        ? `Đã đổi vai trò "${user.username}" thành ${role}. Phiên đang mở nhận quyền mới ở yêu cầu kế tiếp.`
        : `"${user.username}" đã có vai trò ${role}, không thay đổi gì.`);
    }
  } finally {
    svc.close();
  }

  if (!config.authEnabled) {
    console.log('Lưu ý: AUTH_ENABLED=false nên web chưa yêu cầu đăng nhập. Đặt AUTH_ENABLED=true trong server/.env rồi khởi động lại backend.');
  } else if (mode !== config.mode) {
    console.log(`Lưu ý: backend đang cấu hình MODE=${config.mode}, khác DB vừa sửa (${mode}).`);
  }
}

main().catch((err) => {
  if (err instanceof CliError) {
    console.error(err.message);
    process.exitCode = err.exitCode;
    return;
  }
  console.error('Lỗi không mong muốn:', err?.message ?? err);
  process.exitCode = 1;
});
