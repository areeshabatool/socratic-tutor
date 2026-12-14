# Host the tutor on PythonAnywhere (free plan)

These steps put the tutor online at `https://yourusername.pythonanywhere.com`, using Groq for
the tutor and for voice input. Replace `yourusername` with your PythonAnywhere username
everywhere below.

What you need first:

- A free PythonAnywhere account (pythonanywhere.com).
- A free Groq API key (console.groq.com). Keep it private: never paste it into the
  repository, an issue or a chat.

Why this works on the free plan: the free plan only lets the app reach sites on its
allowlist, and `api.groq.com` is one of them. With `LLM_PROVIDER=groq` and
`STT_PROVIDER=groq` the app never tries to reach Ollama and never loads a local Whisper
model, so `requirements.txt` stays small (Flask and requests). The heavy local voice
package is in `requirements-local.txt`, which you do **not** install here.

## 1. Get the code and a virtualenv

Open **Consoles → Bash** and run:

```bash
git clone https://github.com/areeshabatool/socratic-tutor.git
cd socratic-tutor
mkvirtualenv --python=/usr/bin/python3.13 tutor-venv
pip install -r requirements.txt
```

Use the newest Python that PythonAnywhere offers: type `ls /usr/bin/python3.*` to see the
list, and change `python3.13` if there is a newer one. Remember the version you chose, you
need it again in step 2.

`mkvirtualenv` switches the virtualenv on for you. If you open a new console later, switch
it on again with `workon tutor-venv`.

## 2. Add the web app

1. Open the **Web** tab and click **Add a new web app**.
2. Click **Next** on the domain page (the free domain is `yourusername.pythonanywhere.com`).
3. Choose **Manual configuration** (not "Flask"), then the **same Python version** as your
   virtualenv, then **Next**.
4. On the Web tab, find **Virtualenv** and enter: `/home/yourusername/.virtualenvs/tutor-venv`
5. Find **Source code** and enter: `/home/yourusername/socratic-tutor`
6. Optional but recommended: turn on **Force HTTPS**.

## 3. Paste the WSGI file

1. On the Web tab, click the **WSGI configuration file** link
   (`/var/www/yourusername_pythonanywhere_com_wsgi.py`).
2. Delete everything in it.
3. Paste in the contents of `deploy/pythonanywhere_wsgi_example.py` from this repository.
4. Change `yourusername` in `PROJECT_DIR` to your username.
5. Replace the three `PLACEHOLDER` values:
   - `GROQ_API_KEY`: your Groq key.
   - `TUTOR_PIN`: a PIN only tutors and parents know (it reveals stored answers).
   - `SECRET_KEY`: a long random string. Make one in the Bash console with
     `python -c "import secrets; print(secrets.token_hex(32))"`.
6. Click **Save**.

Your real secrets now live only in that file on PythonAnywhere. Never copy them back into
the repository.

## 4. Reload and open

Go back to the **Web** tab and click the big green **Reload** button. Open
`https://yourusername.pythonanywhere.com`: the status chip should read "Online tutor ready".

To check the server directly, open `/api/health`: it should show `"provider": "groq"` and
`"ollama": "skipped"`.

If something goes wrong, the Web tab links an **Error log**: the last lines usually say
what is missing (for example a typo in the WSGI file).

## Update the site after a change

In a Bash console:

```bash
cd ~/socratic-tutor
git pull
workon tutor-venv
pip install -r requirements.txt   # only needed if requirements.txt changed
```

Then click **Reload** on the Web tab. A reload clears all open tutor sessions (they are kept
in memory), so do it when students are not in the middle of a problem.

## Keep the site running (every month)

Free web apps are switched off after one month unless you extend them. Once a month, log in,
open the **Web** tab and click **Run until 1 month from today**. PythonAnywhere also emails
you a reminder before it expires.

## Good to know

- **One worker is fine.** The free plan runs one web worker. Sessions and the rate limits
  are kept in that worker's memory, which is exactly what the app expects (on Render it is
  also run with one worker).
- **Daily limit.** At most `AI_DAILY_LIMIT` (default 800) Groq requests per day in total;
  then students see "The tutor is resting for today, come back tomorrow." To change it, set
  `AI_DAILY_LIMIT` in the WSGI file and reload.
- **Voice input** uses Groq's Whisper, so the recordings go to Groq (from memory, never to
  disk). The privacy page at `/privacy` says so.
