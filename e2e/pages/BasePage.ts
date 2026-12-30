import { Locator, Page } from '@playwright/test';
import { env } from '../utils/env';

export abstract class BasePage {
  constructor(protected readonly page: Page) {}

  /** The app routes by hash: #/employees, #/employee/<id>, #/audit_logs. */
  async gotoHash(hash: string): Promise<void> {
    await this.page.goto(`${env.baseUrl}/${hash ? `#/${hash}` : ''}`);
  }

  /** Inputs whose <label> is a sibling without htmlFor (a known accessibility gap, see the gap analysis). */
  fieldNextTo(scope: Locator | Page, labelText: string): Locator {
    return scope.getByText(labelText, { exact: true })
      .locator('xpath=(following-sibling::input | following-sibling::select | following-sibling::textarea | ../following-sibling::select | ../following-sibling::input | following-sibling::div[1]//input)[1]');
  }
}
