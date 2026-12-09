import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  firmarToken,
  verificarToken,
  requerirAutenticacion,
  requerirRoles
} from '../src/middlewares/auth.middleware.js';
import { hashPassword, verifyPassword } from '../src/utils/security.js';
import { AuthController, DEMO_PASSWORD_HASH } from '../src/controllers/auth.controller.js';

function crearMockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    }
  };
  return res;
}

describe('AuthMiddleware — Tokens HMAC-SHA256 y Control RBAC', () => {
  const originalStrict = process.env.AUTH_STRICT;
  const originalDisableDb = process.env.DISABLE_DB;

  beforeEach(() => {
    process.env.DISABLE_DB = 'true';
  });

  afterEach(() => {
    if (originalStrict === undefined) {
      delete process.env.AUTH_STRICT;
    } else {
      process.env.AUTH_STRICT = originalStrict;
    }
    if (originalDisableDb === undefined) {
      delete process.env.DISABLE_DB;
    } else {
      process.env.DISABLE_DB = originalDisableDb;
    }
  });

  it('firma y verifica correctamente un token HMAC-SHA256', () => {
    const token = firmarToken({
      id: 'a0000000-0000-0000-0000-000000000001',
      email: 'admin@medpulse.clinic',
      rol: 'ADMINISTRADOR'
    });

    const payload = verificarToken(token);
    assert.ok(payload, 'El token válido debe verificarse');
    assert.equal(payload?.sub, 'a0000000-0000-0000-0000-000000000001');
    assert.equal(payload?.rol, 'ADMINISTRADOR');
  });

  it('rechaza tokens alterados o expirados', () => {
    const token = firmarToken({
      id: 'd0000000-0000-0000-0000-000000000001',
      email: 'juan.perez@gmail.com',
      rol: 'PACIENTE'
    });

    const alterado = token.slice(0, -4) + 'XXXX';
    assert.equal(verificarToken(alterado), null);

    const expirado = firmarToken(
      { id: 'd0000000-0000-0000-0000-000000000001', email: 'juan.perez@gmail.com', rol: 'PACIENTE' },
      -10
    );
    assert.equal(verificarToken(expirado), null);
  });

  it('bloquea con 403 cuando un PACIENTE intenta operar ruta exclusiva de Admin/Secretaria', async () => {
    const tokenPaciente = firmarToken({
      id: 'p-1',
      email: 'juan.perez@gmail.com',
      rol: 'PACIENTE'
    });

    const req: any = { headers: { authorization: `Bearer ${tokenPaciente}` } };
    const res = crearMockRes();
    let nextCalled = false;

    await requerirRoles(['ADMINISTRADOR', 'RECEPCIONISTA'])(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
  });

  it('permite acceso cuando el rol coincide y rechaza 401 sin token en AUTH_STRICT=true', async () => {
    const tokenAdmin = firmarToken({
      id: 'a-1',
      email: 'admin@medpulse.clinic',
      rol: 'ADMINISTRADOR'
    });

    const reqOk: any = { headers: { authorization: `Bearer ${tokenAdmin}` } };
    const resOk = crearMockRes();
    let nextOk = false;

    await requerirRoles(['ADMINISTRADOR', 'RECEPCIONISTA'])(reqOk, resOk, () => {
      nextOk = true;
    });

    assert.equal(nextOk, true);
    assert.equal(reqOk.authUser?.rol, 'ADMINISTRADOR');

    process.env.AUTH_STRICT = 'true';
    const reqSinToken: any = { headers: {} };
    const resSinToken = crearMockRes();
    let nextStrict = false;

    await requerirRoles(['ADMINISTRADOR'])(reqSinToken, resSinToken, () => {
      nextStrict = true;
    });

    assert.equal(nextStrict, false);
    assert.equal(resSinToken.statusCode, 401);

    const resAuth = crearMockRes();
    let nextAuth = false;
    await requerirAutenticacion(reqSinToken, resAuth, () => {
      nextAuth = true;
    });
    assert.equal(nextAuth, false);
    assert.equal(resAuth.statusCode, 401);
  });

  it('hashea y verifica contraseñas con scrypt y bloquea permitirSinTokenEnDemo=false aunque AUTH_STRICT sea false', async () => {
    const hash = hashPassword('ClaveSegura#2026');
    assert.ok(hash.startsWith('scrypt$'));
    assert.equal(verifyPassword('ClaveSegura#2026', hash), true);
    assert.equal(verifyPassword('Incorrecta', hash), false);
    assert.equal(verifyPassword('MedPulse2026!', DEMO_PASSWORD_HASH), true);

    process.env.AUTH_STRICT = 'false';
    const reqInit: any = { headers: {} };
    const resInit = crearMockRes();
    let nextInit = false;
    await requerirRoles(['ADMINISTRADOR'], { permitirSinTokenEnDemo: false })(reqInit, resInit, () => {
      nextInit = true;
    });
    assert.equal(nextInit, false);
    assert.equal(resInit.statusCode, 401);

    const reqBadLogin: any = { body: { email: 'admin@medpulse.clinic', password: 'wrong' } };
    const resBadLogin = crearMockRes();
    await AuthController.login(reqBadLogin, resBadLogin);
    assert.equal(resBadLogin.statusCode, 401);

    const reqOkLogin: any = { body: { email: 'admin@medpulse.clinic', password: 'MedPulse2026!' } };
    const resOkLogin = crearMockRes();
    await AuthController.login(reqOkLogin, resOkLogin);
    assert.equal(resOkLogin.statusCode, 200);
    assert.equal(resOkLogin.body.ok, true);
    assert.ok(resOkLogin.body.token);
  });

  it('impide sesiones concurrentes revocando la sesión previa al iniciar sesión desde otro dispositivo', async () => {
    const reqLogin1: any = { body: { email: 'admin@medpulse.clinic', password: 'MedPulse2026!' } };
    const resLogin1 = crearMockRes();
    await AuthController.login(reqLogin1, resLogin1);
    assert.equal(resLogin1.statusCode, 200);
    const token1 = resLogin1.body.token as string;
    assert.ok(token1);

    // Token 1 inicialmente válido
    const reqCheck1: any = { headers: { authorization: `Bearer ${token1}` } };
    const resCheck1 = crearMockRes();
    let next1 = false;
    await requerirAutenticacion(reqCheck1, resCheck1, () => {
      next1 = true;
    });
    assert.equal(next1, true);

    // Segundo login con la misma cuenta reemplaza la sesión anterior
    const reqLogin2: any = { body: { email: 'admin@medpulse.clinic', password: 'MedPulse2026!' } };
    const resLogin2 = crearMockRes();
    await AuthController.login(reqLogin2, resLogin2);
    assert.equal(resLogin2.statusCode, 200);
    assert.equal(resLogin2.body.sesionReemplazada, true);
    const token2 = resLogin2.body.token as string;
    assert.ok(token2);
    assert.notEqual(token1, token2);

    // Token 1 queda inmediatamente revocado con 401 SESSION_REPLACED
    const reqOldCheck: any = { headers: { authorization: `Bearer ${token1}` } };
    const resOldCheck = crearMockRes();
    let nextOld = false;
    await requerirAutenticacion(reqOldCheck, resOldCheck, () => {
      nextOld = true;
    });
    assert.equal(nextOld, false);
    assert.equal(resOldCheck.statusCode, 401);
    assert.equal(resOldCheck.body.code, 'SESSION_REPLACED');

    // Token 2 sigue activo
    const reqCheck2: any = { headers: { authorization: `Bearer ${token2}` } };
    const resCheck2 = crearMockRes();
    let next2 = false;
    await requerirAutenticacion(reqCheck2, resCheck2, () => {
      next2 = true;
    });
    assert.equal(next2, true);

    // Logout revoca el token 2 también
    const reqLogout: any = { headers: { authorization: `Bearer ${token2}` } };
    const resLogout = crearMockRes();
    await AuthController.logout(reqLogout, resLogout);
    assert.equal(resLogout.statusCode, 200);

    const reqCheckAfterLogout: any = { headers: { authorization: `Bearer ${token2}` } };
    const resCheckAfterLogout = crearMockRes();
    let nextAfterLogout = false;
    await requerirAutenticacion(reqCheckAfterLogout, resCheckAfterLogout, () => {
      nextAfterLogout = true;
    });
    assert.equal(nextAfterLogout, false);
    assert.equal(resCheckAfterLogout.statusCode, 401);
  });
});

