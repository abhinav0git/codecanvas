SEP = "-"


def fmt(v):
    return f"{v}{SEP}"


def double(v):
    return v * 2


class Base:
    def shared(self):
        return double(2)
