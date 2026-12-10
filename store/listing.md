# Store listing

Text for the Chrome Web Store and Microsoft Edge Add-ons, ready to paste. Each block is one field.

The package to upload is the ZIP that `scripts\pack.ps1` makes in `dist\`: it holds only the files the extension runs on.

## Store listing

**Name** (comes from `manifest.json`)

```
Auto Account & MR Alerts for GitLab
```

**Summary** (comes from `manifest.json`, at most 132 characters)

```
Opens every GitLab link with the right account, and tells you when anything happens on your merge requests.
```

**Category**

```
Developer Tools
```

**Language**

```
English
```

**Description**

```
Work with more than one GitLab™ account? Then you know this: you click a link and land on a 404. The page isn't gone. You're just signed in as the wrong account. Sign out, sign in, open the link again.

Auto Account & MR Alerts for GitLab ends that. Click the link, and the page opens with the account that can see it.

HOW IT WORKS
• Sign in to each of your gitlab.com accounts once. Each is remembered on its own and stays ready to use.
• The first time a link gives a 404, the extension tries your other accounts. The one that opens the page is remembered for that group. If that account later loses access, the one that can open it takes over. Nothing to set up.
• Next time, it switches straight away. No 404 on the way.
• If none of your accounts can open a page, you go back to the account you started with, and the menu offers to add the account that can: sign in, and the page opens with it.
• The menu lists your recent projects from all your accounts, with the merge requests you opened in each and where they stand: waiting for review, changes requested, merged. The one something last happened on comes first. One click opens one with the right account.
• When one of your merge requests moves on, or someone comments on it, approves it or adds a commit, the toolbar badge shows it: green when approved or merged, orange when it needs you. A finished one leaves the list a day after you've seen it, or a week after it finished.
• Otherwise the toolbar badge shows which account is in use. One click in the menu switches by hand.

YOUR DATA STAYS WITH YOU
• Your saved accounts stay in your browser, on your computer. Nothing is sent to the developer or anyone else.
• The extension talks only to gitlab.com, to ask which account is signed in and where the merge requests in your list stand and what was done on them (every 5 minutes while one is open, or closed and still listed). No analytics, no tracking.
• It works only on gitlab.com and can't see any other site.

OPEN SOURCE
The full code is on GitHub: https://github.com/naveed-toro/auto-account-for-gitlab

Works with gitlab.com, not with self-hosted GitLab.

This extension is not affiliated, endorsed, sponsored, or approved with or by GitLab Inc. GITLAB is a trademark of GitLab Inc. in the United States and other countries and regions.
```

**Homepage and support**

```
https://github.com/naveed-toro/auto-account-for-gitlab
```

## Privacy practices (Chrome Web Store)

**Single purpose**

```
Work on gitlab.com with your accounts: every GitLab link opens with the saved account that can access it, and the projects and merge requests you opened stay one click away, with where each merge request stands.
```

**Why `alarms`**

```
While a merge request in the user's list is open, or closed and still listed (it can be reopened), the extension asks gitlab.com every 5 minutes where it stands and what was done on it, so the toolbar badge can tell the user when it is approved, merged, commented on or needs them. The alarm is removed when none of these is left.
```

**Why `cookies`**

```
To save each gitlab.com account's sign-in cookies and swap them when the user switches accounts. Only gitlab.com cookies are read or written.
```

**Why `storage`**

```
To keep the user's saved accounts, which group opens with which account, and the recent projects and merge requests on the user's own device.
```

**Why `webRequest`**

```
To notice when a gitlab.com page starts loading, so the extension can switch to the account that owns that group, and when it answers 404, so it can try the user's other saved accounts. Only gitlab.com requests are observed. Nothing is blocked or changed.
```

**Why the host permission `https://gitlab.com/*`**

```
The extension works only on gitlab.com. It reads and sets gitlab.com cookies, watches gitlab.com page loads, and asks gitlab.com's API which account is signed in and where the merge requests the user opened stand and what was done on them.
```

**Remote code**

```
No, I am not using remote code.
```

**Data usage.** Tick these four, leave the rest empty:

- **Personally identifiable information**: the usernames of the saved accounts, and the first name of whoever last did something on a merge request (like "Mark"), until the user has seen it.
- **Authentication information**: the saved gitlab.com cookies.
- **Web history**: the gitlab.com groups the extension remembers, and the projects and merge requests in its recent list.
- **Website content**: the titles and status of the merge requests in that list, and who last did what on one (like "Mark commented") until the user has seen it.

All four stay on the user's device and are never sent anywhere. Tick all three certifications: the data is not sold, not used for anything unrelated to the single purpose, and not used for credit decisions.

**Privacy policy URL**

```
https://github.com/naveed-toro/auto-account-for-gitlab/blob/main/PRIVACY.md
```

## Microsoft Edge Add-ons

Use the same name, description, category and privacy policy URL as above.
