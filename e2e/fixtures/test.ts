import { test as base, expect, APIRequestContext, Page } from '@playwright/test';
import { Api, body } from '../api';
import { newApiContext, sessionFor, Session, TOKEN_STORAGE_KEY } from '../utils/auth';
import { env, RoleKey } from '../utils/env';
import { employeeData } from './data';
import { acknowledgePendingPolicies } from '../utils/policies';

export interface CreatedEmployee {
  employee: { _id: string; employeeCode: string; firstName: string; lastName: string; workEmail?: string; [k: string]: any };
  loginId: string;
  loginEmail: string;
  invite: { devInviteLink?: string; [k: string]: unknown } | null;
  payload: Record<string, any>;
}

export interface ActivatedEmployee extends CreatedEmployee { session: Session; api: Api }

type Fixtures = {
  /** API clients signed in as a sheet role (cached tokens). */
  as: (role: RoleKey) => Promise<Api>;
  /** A session (token + user) for a role. */
  sessionOf: (role: RoleKey) => Promise<Session>;
  /** A department name that exists. */
  department: string;
  /** HR creates an employee through the API; it is deactivated again after the test. */
  createEmployee: (overrides?: Record<string, unknown>) => Promise<CreatedEmployee>;
  /** Sets the employee's password through their setup link, signs them in, acknowledges mandatory policies. */
  activate: (created: CreatedEmployee) => Promise<ActivatedEmployee>;
  /** Opens the app in the browser already signed in with this token. */
  signInUi: (page: Page, token: string) => Promise<void>;
};

export const test = base.extend<Fixtures>({
  as: async ({}, use) => {
    const contexts: APIRequestContext[] = [];
    await use(async (role) => {
      const s = await sessionFor(role);
      const ctx = await newApiContext(s.token);
      contexts.push(ctx);
      return new Api(ctx);
    });
    for (const c of contexts) await c.dispose();
  },

  sessionOf: async ({}, use) => { await use((role) => sessionFor(role)); },

  department: async ({ as }, use) => {
    const res = await (await as('HR')).org.departments();
    expect(res.ok(), 'GET /departments').toBeTruthy();
    const depts: { name: string }[] = (await body(res)).departments || [];
    if (!depts.length) throw new Error('No departments exist; seed the backend first.');
    await use(depts[0].name);
  },

  createEmployee: async ({ as, department }, use) => {
    const created: string[] = [];
    const hr = await as('HR');
    await use(async (overrides = {}) => {
      const payload = employeeData(department, overrides);
      const res = await hr.employees.create(payload);
      const b = await body(res);
      if (res.status() !== 201) throw new Error(`Test setup: POST /employees returned ${res.status()}: ${JSON.stringify(b).slice(0, 400)}`);
      created.push(b.employee._id);
      return { ...b, payload } as CreatedEmployee;
    });
    // Teardown: employees cannot be deleted (records are retained), so they are made inactive with login disabled.
    const admin = await as('ADMIN');
    for (const id of created) await admin.employees.setStatus(id, 'INACTIVE', false).catch(() => undefined);
  },

  activate: async ({}, use) => {
    const contexts: APIRequestContext[] = [];
    await use(async (created) => {
      const link = created.invite?.devInviteLink;
      if (!link) throw new Error('No devInviteLink in the create response (is e-mail configured on this backend?).');
      const token = new URL(link.replace('#', '')).searchParams.get('token') || /token=([^&]+)/.exec(link)?.[1];
      if (!token) throw new Error(`No token in invite link ${link}`);
      const anon = await newApiContext();
      contexts.push(anon);
      const res = await new Api(anon).auth.setupPassword(decodeURIComponent(token), env.newEmployeePassword);
      const b = await body(res);
      if (!res.ok()) throw new Error(`Test setup: setup-password returned ${res.status()}: ${JSON.stringify(b).slice(0, 300)}`);
      const session: Session = { token: b.accessToken, user: b.user };
      const ctx = await newApiContext(session.token);
      contexts.push(ctx);
      const api = new Api(ctx);
      // Clear the new-hire policy gate so the portal opens
      await acknowledgePendingPolicies(api);
      return { ...created, session, api };
    });
    for (const c of contexts) await c.dispose();
  },

  signInUi: async ({}, use) => {
    await use(async (page, token) => {
      await page.addInitScript(([key, value]) => { window.localStorage.setItem(key, value); }, [TOKEN_STORAGE_KEY, token] as const);
    });
  },
});

export { expect };
