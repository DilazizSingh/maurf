<?php
// Maurf analytics settings. Lives on the server at ~/maurf-private/analytics.php, outside
// public_html: never served, never in git, never in the app. Permissions 600.
// SETUP.md, section 12.
return [
    // mPanel → Databases → MySQL: the database and the user you created for analytics.
    'db_host' => 'localhost',
    'db_name' => '',
    'db_user' => '',
    'db_pass' => '',

    // Sign-in for https://maurf.com/admin/analytics/ (password: 12 characters or more).
    'admin_user' => 'admin',
    'admin_password' => '',

    // GitHub Releases download counts. The token is only needed while the repository is
    // private: a fine-grained token with read-only "Contents" access to this one repository.
    'github_repo' => 'DilazizSingh/maurf',
    'github_token' => '',

    // Random; keys the hashed values the rate limits use. Set once, then leave it.
    'salt' => '',
];
