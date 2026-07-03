# Wordle Solver

Take a screenshot of your Wordle game, drop it in, and it tells you which words still fit. You can also just type the board in yourself. It lists the answers that are still possible and points you at a good word to play next.

## Using it

Open `index.html` in a browser. No build step, no server, so double clicking the file is enough.

There are three ways to load a game: drop a screenshot onto the page, paste one with Ctrl+V or Cmd+V, or click to pick a file. You can also skip the screenshot and type the letters straight into the board.

The tile colors are the same as Wordle:

- green: right letter, right spot
- yellow: right letter, wrong spot
- gray: not in the word

Click a tile to change its color. To fix a wrong letter, click the tile and type the right one. The word list updates as you type, so there is no solve button to press.

Whatever you enter is saved in the browser, so it survives a refresh or closing the tab.

## Reading screenshots

The reader runs OCR in the browser. The first screenshot downloads the OCR engine, which needs an internet connection that one time. After that it stays cached. Light, dark, and high-contrast themes all work. It will not get every tile right, so give the letters and colors a quick check after a read and fix any that are off.

## How it works

It checks every legal five-letter word against your clues, repeated letters included, and keeps the ones that still fit. The common answer words are shown first and in bold; rarer valid words are still listed, just dimmed, so an answer the game added later never gets dropped. When the list gets small, it scores the remaining guesses by how much each one is expected to cut it down. Sometimes the best word to play is not one of the possible answers, and it will suggest that word when it narrows things faster.

## Notes

Everything runs locally, and nothing you load leaves the page. Manual entry works with no connection at all. Only the screenshot reader needs that single download the first time.
