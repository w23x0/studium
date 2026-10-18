// 项目页：项目对话顶上的面包屑回项目页；项目页的输入框说的话进项目对话、发完跳过去；对话列表与“打开项目对话”；
// 来龙去脉在开发者面板里。会新建一个项目、发消息，所以排在主路径与左栏之后跑（见 playwright.config.ts）。
import { expect, test } from '@playwright/test';
import { E2E_TOKEN } from '../playwright.config.ts';

test('项目页：面包屑回项目页、输入框发话跳到项目对话、打开项目对话、来龙去脉在面板里', async ({
  page,
}) => {
  await page.goto(`/?token=${E2E_TOKEN}`);
  await page.getByTestId('sidebar-new').click();

  // 新项目开在项目对话：顶上是“项目名 / 项目对话”，点项目名回项目页
  await expect(page.locator('main header').first()).toContainText('项目对话');
  await page.getByTestId('crumb-project').click();
  const home = page.getByTestId('project-home');
  await expect(home).toBeVisible();
  await expect(home.getByTestId('project-next-step')).toBeVisible();
  await expect(home.getByTestId('project-progress')).toHaveCount(0);
  await expect(home.getByTestId('project-chats')).toContainText('还没有对话');
  // 右栏：资料、阶段复盘、我的产出
  await expect(home.getByTestId('reviews')).toBeVisible();
  await expect(home.getByTestId('my-outputs')).toBeVisible();

  // 输入框说一句：进项目对话，页面跳过去
  await home.getByLabel('输入').fill('我想学力学');
  await home.getByRole('button', { name: '发送' }).click();
  await expect(page.getByTestId('project-home')).toHaveCount(0);
  await expect(page.getByTestId('user-message')).toHaveText('我想学力学');
  await expect(page.getByTestId('assistant-message')).toContainText('（假模型）收到');

  // 回项目页，从“打开项目对话”再进去
  await page.getByTestId('crumb-project').click();
  await page.getByTestId('open-project-chat').click();
  await expect(page.getByTestId('user-message')).toHaveText('我想学力学');

  // 学习之间的来龙去脉：在开发者面板首页
  await page.getByTestId('crumb-project').click();
  await page.getByTestId('panel-toggle').click();
  await page.getByTestId('nav-relations').click();
  await expect(page.getByTestId('loop-relations')).toBeVisible();
});
