// Resolve menu actions with includeHidden: true, then open their real summaries.
// This also works for the shared news controls, which remain outside menus.
export async function openNovelAction(button) {
  const menus = button.locator('xpath=ancestor::details[contains(concat(" ", normalize-space(@class), " "), " novel-action-menu ")]');
  for (let index = 0; index < await menus.count(); index++) {
    const menu = menus.nth(index);
    if (await menu.getAttribute('open') === null) await menu.locator(':scope > summary').click();
  }
  return button;
}

export async function clickNovelAction(button) {
  await openNovelAction(button);
  await button.click();
}
