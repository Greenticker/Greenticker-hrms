import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export class LoginPage extends BasePage {
  readonly email: Locator; readonly password: Locator; readonly submit: Locator; readonly otp: Locator; readonly verify: Locator;
  constructor(page: Page) {
    super(page);
    this.email = page.getByPlaceholder('name@company.com', { exact: true });
    this.password = page.locator('input[type="password"]').first();
    this.submit = page.getByRole('button', { name: /sign in to workspace/i });
    this.otp = page.getByLabel(/one-time code/i);
    this.verify = page.getByRole('button', { name: 'Verify' });
  }
  async open(): Promise<void> { await this.gotoHash(''); }
  async login(email: string, password: string): Promise<void> {
    await this.email.fill(email);
    await this.password.fill(password);
    await this.submit.click();
  }
  errorMessage(): Locator { return this.page.getByText(/invalid email or password|deactivated|access ended|not activated|locked/i); }
}
