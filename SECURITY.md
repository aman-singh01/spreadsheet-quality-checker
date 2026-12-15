# Security

The tool is one static page that reads a file in the browser and sends nothing anywhere. A Content-Security-Policy in the page blocks all network connections (`connect-src 'none'`), and all file text shown on screen is HTML-escaped.

**Report a vulnerability** privately through GitHub's "Report a vulnerability" button on the Security tab of this repository (please do not open a public issue for it). Examples worth reporting: a file that makes the page run script, a way to make it send data out, or a file that hangs the browser. I will answer within a week.

**Out of scope:** the content of the spreadsheets you check, and the accuracy of what the checker flags (use the bug report template for wrong flags).
