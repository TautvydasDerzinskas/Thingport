# Share links

A share link opens one of your models to anyone who has it, without an account. They get a page with that model and
nothing else: no menu, no search and no way to the rest of your library. Signed-in people see the same page.

Share links are off by default. An admin turns them on under **Administration → Social → Share links**, which works with
[social features](social.md) off.

## Share a model

1. Open the model's ⋮ menu and choose **Share link…**. The link is made as the dialog opens.
2. Pick what people can do and when it expires. Both are saved as you change them.
3. Choose **Copy** and send it.

Closing the dialog without copying a new link removes it, so looking leaves nothing public behind.

| Setting        | What it does                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| **People can** | **View and download**, the default, or **View**: pictures, description and the 3D preview, without downloads |
| **Expires**    | After **7 days**, **30 days** (the default) or **Never**                                                     |

A model has one link. Opening the dialog again shows the same one, and changing its settings keeps its address. Only your
own library's models can be shared this way, not ones other people share with you.

**View** hides the downloads, but a 3D preview has to send the model's shape to the browser, so someone determined could
save that. If the shape itself mustn't get out, don't share it.

If the model's [licence](licenses.md) doesn't allow sharing its files, the dialog says so. It's only a warning: whether to
share is up to you.

## See and stop your links

**Shared links** lists every link you've made, with what it allows, when it expires and how many times it was opened. It's
in the menu under your avatar once you have a link. Copy, change or delete them there. A deleted link stops working at
once, for everyone, and its address never works again. An expired one works again when you give it more time.

Admins see everyone's links under **Administration → Social** and can delete any of them. Turning **Share links** off
stops all of them at once; they work again when it's turned back on.

## The address

Links start with the instance's public URL, set under **Administration → Auth**, or with the address you're using when
there is none. The people you send one to have to be able to reach it: a link that starts with `http://192.168.1.20` only
works on your network. See [reverse proxy](../guides/reverse-proxy.md) to reach your Thingport instance from outside.

The address holds a long random key, so it can't be guessed, and search engines are told not to list the page. Anyone who
has it can pass it on, though. Downloads are limited for each link and each visitor, so a link that gets around can't take
your whole connection.
