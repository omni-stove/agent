-- The host a repo's preview sign-in may be typed into: environment_url comes from whoever can create a deployment
-- on the repo, so without it the sign-in would be sent to any host they name. Either a host as is (pr.example.com)
-- or a suffix as *.example.pages.dev, lowercased (src/preview/logins.ts). NULL on the sign-ins set before it, which
-- are not used until an admin sets them again with the host.
ALTER TABLE preview_logins ADD COLUMN host TEXT CHECK (host <> '');

-- NULL on the drafts made before it, which can no longer be saved.
ALTER TABLE preview_login_drafts ADD COLUMN host TEXT CHECK (host <> '');
