# Privacy policy

*Auto Account for GitLab — last updated December 4, 2026*

The short version: everything the extension knows stays in your browser, on your computer. Nothing is sent to me or to anyone else.

## What it stores

The extension keeps this in your browser's local extension storage:

- **Your saved accounts.** For each account you sign in with: its gitlab.com cookies (this is what keeps you signed in), its username, and when it was saved.
- **Recent projects and merge requests.** The address of the last 10 projects you opened on gitlab.com (like `my-company/web-app`), the merge requests you opened there (number, title, target branch and where it stands), which account opened each, and which projects' merge request lists you closed. A merge request is dropped 3 days after it is merged or closed and you last opened it.
- **Which address opens with which account.** The first part of a gitlab.com address (a group or user name, like `my-company`) and the account that can open it.
- **Which account is in use right now.**

## What it reads

- Cookies for **gitlab.com only**, to save an account and to switch between accounts.
- The addresses of **gitlab.com pages only** as they load, to see which group a link belongs to and whether GitLab answered with a 404. When you open the extension menu, also the addresses of your open gitlab.com tabs, so a page whose loading it missed still shows up in the list.

It does not read any other site, and it can't see the addresses of your other tabs.

## Who it talks to

Only gitlab.com itself: to ask which account is signed in and, when you open the menu, where the merge requests in your list stand. There are no other servers, no analytics, and no tracking. I have no server that receives anything from the extension.

## Sharing

Nothing is shared, sold or transferred to anyone.

## Security

Saved sessions are stored unencrypted, just like the browser's own cookies. Anyone who can use your browser profile can use them, so don't install the extension on a shared computer.

## Deleting your data

- Click **✕** next to an account in the extension menu to delete that account, its saved cookies, its rules, and its recent projects and merge requests.
- Uninstall the extension to delete everything it stored.

## Changes

If this policy changes, the new version is published here, with a new date at the top.

## Contact

Questions or problems: [open an issue on GitHub](https://github.com/naveed-toro/auto-account-for-gitlab/issues).
