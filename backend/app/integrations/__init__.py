"""Job portals: publish a job to Naukri / iimjobs / hirist (Zwayam), foundit and Internshala, and
take their applications and status changes back. See docs/integrations/README.md.

    base.py      the adapter contract, shared HTTP and validation
    zwayam.py, foundit.py, internshala.py, mock.py
                 one file per portal: endpoints, field mapping, rules and webhook format
    registry.py  portal name -> adapter
    crypto.py    encryption of portal credentials
    records.py   locks and the call / webhook log, kept in MongoDB outside the in-memory store
    applications.py  a received application -> our candidate
    service.py   what the rest of the app calls: connect, publish, close, applications
    worker.py    runs the queued work, from Vercel Cron or the local loop
"""
