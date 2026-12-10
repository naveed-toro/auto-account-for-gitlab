# Privacy policy

*Auto Account & MR Alerts for GitLab — last updated December 10, 2026*

The short version: everything the extension knows stays in your browser, on your computer. Nothing is sent to me or to anyone else.

## What it stores

The extension keeps this in your browser's local extension storage:

- **Your saved accounts.** For each account you sign in with: its gitlab.com cookies (this is what keeps you signed in), its username, and when it was saved.
- **Recent projects and merge requests.** The address of the last 10 projects you opened on gitlab.com (like `my-company/web-app`), the merge requests you opened there (number, title, target branch and where it stands), which account opened each, and which projects' merge request lists you closed. An open merge request stays until it is merged or closed; a finished one is dropped a day after you've seen it in the extension menu, or a week after it finished if you never open the menu. For the toolbar badge, it also notes which ones changed since you last opened the menu, and what someone else last did on each, in GitLab's words (like "Mark commented" or "Mark approved"), until you have seen it in the menu. It also notes when each last changed, to list the newest first. It never keeps what a comment says.
- **Which group opens with which account.** The first part of a gitlab.com address (a group or user name, like `my-company`) and the account that last opened it.
- **Which account is in use right now.**
- **Accounts you removed.** Their names, so that an account you removed is not saved again on its own while it is still signed in. The menu offers to remember it again.
- **Which of the menu's tips you closed.**

## What it reads

- Cookies for **gitlab.com only**, to save an account and to switch between accounts.
- The addresses of **gitlab.com pages only** as they load, to see which group a link belongs to and whether GitLab answered with a 404. When you open the extension menu, also the addresses of your open gitlab.com tabs, so a page whose loading it missed still shows up in the list.

It does not read any other site, and it can't see the addresses of your other tabs.

## Who it talks to

Only gitlab.com itself, through GitLab's own API with your gitlab.com session: to ask which account is signed in, and where the merge requests in your list stand and what was done on them (GitLab's notes on them, like comments and approvals, and who closed, merged or reopened one). That is asked when you open the extension menu, and every 5 minutes in the background while one of them is open, or closed and still in the list, only for the account signed in. When none is, nothing is asked in the background. There are no other servers, no analytics, and no tracking. I have no server that receives anything from the extension.

## Sharing

Nothing is shared, sold or transferred to anyone.

## Limited Use

The use of information received by this extension adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements. It is used only for the features described here.

## Security

Saved sessions are stored unencrypted, just like the browser's own cookies. Anyone who can use your browser profile can use them, so don't install the extension on a shared computer.

## Deleting your data

- Point at an account in the extension menu and click its **✕** to delete that account, its saved cookies, the groups remembered for it, and its recent projects and merge requests.
- Uninstall the extension to delete everything it stored.

## Changes

If this policy changes, the new version is published here, with a new date at the top.

## Contact

Questions or problems: [open an issue on GitHub](https://github.com/naveed-toro/auto-account-for-gitlab/issues).
