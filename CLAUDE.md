# Commit messages

When a commit changes something users will notice, add one line per change to the end of its message, in plain language. These lines feed the public changelog:

    Changelog-New: Dark mode for the settings page.
    Changelog-Improved: ...
    Changelog-Fixed: ...

Leave them out for README, test, build and other internal changes. Don't add new entries to CHANGELOG.md by hand, since the workflow does it after the push. Run `git pull --rebase` before pushing.

# Unfinished features

There are none: everything up to 3.0 is released. `globalThis.__PREVIEW__`, `__COMPOSE__` and `__SIGNATURES__` are old test switches that `scripts/build.mjs` now always turns on. To hold back a new feature, give it its own switch there, and keep it out of the README and changelog until the user says to launch it.

# Releases

Before any release, run `npm run qa` and then the hand checks in QA.md. Don't publish until both pass, and don't report a hand check as done unless someone did it.
