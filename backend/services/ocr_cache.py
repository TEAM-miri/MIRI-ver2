"""Short-lived, user-scoped OCR reuse. Never stores images, tokens or failed OCR."""
from collections import OrderedDict
from hashlib import sha256
from time import monotonic


class OCRCache:
    def __init__(self, *, ttl=300, capacity=32, per_user=2, clock=monotonic):
        self.ttl, self.capacity, self.per_user, self.clock = ttl, capacity, per_user, clock
        self._items = OrderedDict()

    def _purge(self):
        now = self.clock()
        for key, (expires, _) in list(self._items.items()):
            if expires <= now:
                del self._items[key]

    def key(self, user_id, image):
        return (user_id, sha256(image).digest())

    def get(self, key):
        self._purge()
        item = self._items.get(key)
        if item is None:
            return None
        self._items.move_to_end(key)
        return item[1]

    def put(self, key, value):
        self._purge()
        if self.ttl <= 0 or self.capacity <= 0 or self.per_user <= 0:
            return
        self._items.pop(key, None)
        owned = [other for other in self._items if other[0] == key[0]]
        while len(owned) >= self.per_user:
            del self._items[owned.pop(0)]
        while len(self._items) >= self.capacity:
            self._items.popitem(last=False)
        self._items[key] = (self.clock() + self.ttl, value)

    def clear(self):
        self._items.clear()

    def clear_user(self, user_id):
        for key in list(self._items):
            if key[0] == user_id:
                del self._items[key]
