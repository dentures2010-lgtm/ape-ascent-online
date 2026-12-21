APE ASCENT ONLINE
=================
This folder is the game plus a small multiplayer server. Everyone who opens the same web
address is in the same world and can see each other: heads, hands, hats and colours.
Up to 16 players. Nothing is saved on the server.

Quest needs the game on a secure (https) web address, so the server has to live on the
internet. Here is the easiest free way. You only do this once.


PART 1: Put the files on GitHub (free)
--------------------------------------
1. Make a free account at github.com and sign in.
2. Click the + at the top right, then "New repository". Name it ape-ascent-online.
   Leave it Public. Click "Create repository".
3. On the next page click "uploading an existing file".
4. Unzip this folder on your computer. Drag these into the GitHub page:
      server.js
      package.json
      package-lock.json
      .gitignore
      the whole "public" folder
   Do not upload a node_modules folder (there isn't one in the zip).
5. Click "Commit changes".


PART 2: Turn it on with Render (free)
-------------------------------------
1. Go to render.com and sign up with your GitHub account.
2. Click "New" then "Web Service", and pick your ape-ascent-online repository.
3. Fill in:
      Language / Runtime:  Node
      Build Command:       npm install
      Start Command:       npm start
      Instance Type:       Free
4. Click "Create Web Service". Wait a few minutes. When it says "Live", Render shows your
   address at the top, something like  https://ape-ascent-online.onrender.com
5. Open that address in the Quest Browser, press "Enter VR". Send the same address to your
   friends. When 2 or more people are in, the wrist display shows "Online 2" and you will see
   each other with a "Player 1", "Player 2" name tag.

The screens on Render's website change now and then. If a button has a slightly different name,
look for the closest one.


THE SECRET GOLDEN BUTTON (only for you)
---------------------------------------
Inside the treehouse, on the wall on the other side of the mirror from the cosmetic station
(to the left of the mirror when you face it), there is a golden button. Pressing it turns your
character into the white stitched-face model. Other players can see you wearing it, but only you
can get the button.

To turn it on you choose a secret key (a password only you know). Make it long, for example
three random words and some numbers. Do not share it.

1. In Render, open your web service, then "Environment", then "Add Environment Variable".
      Key:    OWNER_KEY
      Value:  your secret key
   Save. Render restarts the server.
2. On every device you play on (your Quest, your computer), open your game address ONCE with
   the key on the end:
      https://your-address.onrender.com/?owner=YOUR-SECRET-KEY
   The page remembers it after that. From then on, open the normal address and the
   golden button shows up for you. The key disappears from the address bar by itself.
3. If you ever want to lock it again, change OWNER_KEY in Render. Old devices stop working.

If OWNER_KEY is not set, nobody gets the button. The server checks the key, so changing the page
in a browser does not help anyone else get it.

GOOD TO KNOW
------------
- Free servers on Render go to sleep after 15 minutes with nobody on them. The first person to
  open the address after that waits about a minute while it wakes up. Then it is fast.
- Cosmetics (hat, colour, outfit) are saved in each person's own browser.
- If the server cannot be reached, the game still works on your own as single player.
- To update the game later: in GitHub open public/index.html, replace it with the new file,
  and Render rebuilds by itself.

TRYING IT ON A COMPUTER FIRST (optional)
----------------------------------------
Install Node.js from nodejs.org, open a terminal in this folder, then:
      npm install
      npm start
Open http://localhost:3000 in two browser windows. You will see yourself in both
(keyboard preview only, because Quest needs https).
