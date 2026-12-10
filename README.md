# Auto Account & MR Alerts for GitLab™

A Chrome extension that opens every gitlab.com link with the account that can see it, and tells you when anything happens on your merge requests.

## Why I built it

I work with two GitLab accounts, and different projects belong to different accounts. GitLab lets you be signed in as only one of them at a time. So half the links I opened ended on a 404 page — not because the page was gone, but because I was signed in as the wrong me. Sign out, sign in, open the link again. Many times a day.

Now I just click the link. If it belongs to the other account, the extension switches and the page opens.

## What it does

- **Remembers your accounts on its own.** Sign in once; the account stays signed in, ready to use.
- **Learns which group belongs to which account.** The first time a link gives a 404, it tries your other accounts. The one that opens the page is remembered for that group. If that account later can't open a page there, the others are tried again, and the one that can takes over.
- **Switches straight away next time.** No 404 on the way.
- **Your recent projects and merge requests, from every account.** The menu lists the projects you opened last, each with the account that opened it. Under each project are the merge requests you opened there, each on a card of its own, with one word for where it stands: *Waiting for review*, *Approved*, *Changes requested*, *Merged* and so on. As in a chat list, the one something last happened on comes first, and its project first too. An open one stays until it is merged or closed; a finished one goes away a day after you've seen it in the menu, or a week after it finished if you haven't. Like a folder, a project with merge requests opens and closes their list with a click, and ↗ beside it opens the project. Everything opens with the right account; ✕, shown where the pointer is, takes it off the list.
- **Knows a real 404.** If none of your accounts can open the page, it puts you back on the account you started with.
- **Helps when no saved account can open a page.** The icon shows **?** on that tab, and the menu offers to add the account that can. Sign in with it in that tab, and the page opens again with it; its group is remembered for that account.
- **Tells you when anything happens on a merge request.** While one in the list is open, or closed and still in the list (it can be reopened), the extension asks GitLab every 5 minutes about it. When it moves on, or someone else does anything on it (a comment, an approval, a new commit, closing, merging or reopening it), the toolbar badge shows how many changed: green when approved or merged, orange when it needs you (a comment, an approval taken back, changes requested, a conflict, or closed). *Approved* counts anyone's approval, a reviewer's or not. What you do yourself is not news. Opening the menu shows which, on a light purple card, and what happened and who did it (*Mark commented*, *Mark merged*), and clears the number.
- **Shows who you are.** Otherwise the toolbar badge shows the first two letters of the account in use.

## Install

1. Download this repository (**Code → Download ZIP**) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.

## Use

1. Sign in to GitLab as usual. The extension remembers the account on its own.
2. For your next account, open the extension, click **+ Add** next to your accounts and sign in in the tab that opens. It is remembered too. Use this instead of GitLab's **Sign out**, which would end the first account's saved session. Changed your mind? Click **Cancel**, or close that tab: the account you were on comes back.
3. That's it. Open GitLab links as usual.

To switch by hand, click an account. The one in use is filled in. GitLab then shows it: the page you are on opens again with it, or else GitLab's home does. Away from GitLab, a click on the account in use opens GitLab's home with it, too. There is nothing to set up: which account opens which group is learned, and relearned, on its own.

## How it works

GitLab keeps you signed in with cookies. The extension keeps a copy of each account's gitlab.com cookies and swaps them when needed. Switching does not sign an account out on GitLab, so every saved session stays valid.

GitLab answers 404 for a private page you can't access. That 404 is the signal to try another account.

## Privacy

- Your cookies stay on your computer, in the extension's local storage. Nothing is sent anywhere.
- The extension talks only to gitlab.com, to ask who is signed in, where the merge requests in your list stand and what was done on them: when you open the menu, and every 5 minutes while one of them is open, or closed and still in the list. No analytics, no other servers.
- Saved sessions are stored unencrypted, just like the browser's own cookies. Anyone who can use your browser profile can use them, so don't install it on a shared computer.
- The only warning Chrome shows for it is "Read and change your data on gitlab.com". That is what it needs to swap gitlab.com cookies. It can't see any other site, not even the addresses of your other tabs.

Full details: [privacy policy](PRIVACY.md).

## Limits

- gitlab.com only, not self-hosted GitLab.
- Merge requests of an account that is not in use are checked when you switch to it.
- What it learns covers everything under the first part of an address (`gitlab.com/my-company/…`), not a single project.
- If you press **Sign out** in GitLab, that saved session ends. Sign in to the account again and it is picked up on its own.

## Store package

To make the ZIP for the Chrome Web Store or Microsoft Edge Add-ons, run `powershell -File scripts\pack.ps1` in this folder. It puts only the files the extension runs on into `dist\`.

## Not affiliated with GitLab

This extension is not affiliated, endorsed, sponsored, or approved with or by GitLab Inc. GITLAB is a trademark of GitLab Inc. in the United States and other countries and regions.

## License

[MIT](LICENSE)
