import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export type RecruitmentTab = 'requisitions' | 'candidates' | 'jds' | 'interviews' | 'approvals' | 'referrals';

/** Sidebar "Hiring" (#/recruitment/<tab>): requisitions, candidates, interviews, offer approvals, referrals and their dialogs. */
export class RecruitmentPage extends BasePage {
  readonly heading: Locator; readonly header: Locator; readonly notice: Locator; readonly loading: Locator;
  readonly raiseRequisition: Locator; readonly addCandidate: Locator; readonly referCandidate: Locator;
  readonly candidateSearch: Locator; readonly referrerPrivacyNote: Locator; readonly sidebar: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.getByRole('heading', { name: 'Recruitment & Hiring', level: 1 });
    this.header = this.heading.locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]');
    this.notice = page.getByRole('status').filter({ hasNotText: /^$/ });
    this.loading = page.getByText('Loading recruitment data...');
    this.raiseRequisition = this.header.getByRole('button', { name: 'Raise requisition' });
    this.addCandidate = this.header.getByRole('button', { name: 'Add candidate', exact: true });
    this.referCandidate = this.header.getByRole('button', { name: 'Refer a candidate' });
    this.candidateSearch = page.getByRole('textbox', { name: 'Search candidates' });
    this.referrerPrivacyNote = page.getByText('You see only the people you referred and their status. Interview details stay with HR.');
    this.sidebar = page.getByRole('navigation', { name: 'Main' }).first();
  }

  async open(tab?: RecruitmentTab): Promise<void> {
    await this.gotoHash(tab ? `recruitment/${tab}` : 'recruitment');
    await this.heading.waitFor();
    await this.loading.waitFor({ state: 'hidden' });
  }

  /** A modal dialog by its title. */
  dialog(title: string | RegExp): Locator {
    return this.page.getByRole('dialog').filter({ has: this.page.getByRole('heading', { name: title, level: 3 }) });
  }
  /** The input / select / textarea next to a dialog label (the labels have no htmlFor). */
  field(dialog: Locator, label: string): Locator { return this.fieldNextTo(dialog, label); }
  button(scope: Locator, name: string | RegExp): Locator { return scope.getByRole('button', { name, exact: typeof name === 'string' }); }
  errors(dialog: Locator): Locator { return dialog.getByRole('alert'); }

  /** A requisition, candidate or referral card, found by the exact name in its heading. */
  card(name: string): Locator {
    return this.page.getByRole('heading', { name, exact: true, level: 4 })
      .locator('xpath=ancestor::div[contains(@class,"rounded-") and contains(@class,"border")][1]');
  }
  /** A row of My Interviews, found by the candidate's name. */
  interviewCard(candidateName: string): Locator {
    return this.page.locator('div.rounded-2xl').filter({ has: this.page.getByText(candidateName, { exact: false }) })
      .filter({ has: this.page.getByRole('button', { name: 'Add to calendar' }) });
  }

  /** Sidebar sub-items of Hiring (expands the group first). */
  async hiringMenu(): Promise<Locator> {
    const group = this.sidebar.getByRole('button', { name: /^Hiring/ });
    if ((await group.getAttribute('aria-expanded')) === 'false') await group.click();
    return group.locator('xpath=following-sibling::div[1]').getByRole('button');
  }

  // ---------------------------------------------------------------- actions

  async fillRequisition(data: { title: string; department?: string; positions: number; budgetMin: number; budgetMax: number; description: string; justification?: string }): Promise<Locator> {
    await this.raiseRequisition.click();
    const d = this.dialog('Raise job requisition');
    await this.field(d, 'Position / job title *').fill(data.title);
    if (data.department) await this.field(d, 'Department *').selectOption(data.department);
    await this.field(d, 'Number of positions *').fill(String(data.positions));
    await this.field(d, 'Budget: min annual CTC (₹) *').fill(String(data.budgetMin));
    await this.field(d, 'Budget: max annual CTC (₹) *').fill(String(data.budgetMax));
    await this.field(d, 'Job description (JD) *').fill(data.description);
    if (data.justification) await this.field(d, 'Business justification').fill(data.justification);
    return d;
  }

  /** `jobLabel` is the option text: "<title> — <department>". */
  async addCandidateForm(data: { jobLabel: string; fullName: string; email: string; phone: string; experienceYears?: number }, resume?: { name: string; mimeType: string; buffer: Buffer }): Promise<Locator> {
    await this.addCandidate.click();
    const d = this.dialog('Add candidate');
    await this.field(d, 'Job *').selectOption({ label: data.jobLabel });
    await this.field(d, 'Full name *').fill(data.fullName);
    await this.field(d, 'E-mail *').fill(data.email);
    await this.field(d, 'Mobile *').fill(data.phone);
    if (data.experienceYears !== undefined) await this.field(d, 'Years of experience').fill(String(data.experienceYears));
    if (resume) await d.getByLabel('Resume').setInputFiles(resume);
    return d;
  }
}
