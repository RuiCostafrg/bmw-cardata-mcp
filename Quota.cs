// One serialized broker. Count each outbound REST attempt, including retries.
sealed class Quota
{
    const int Limit = 50;
    DateTime day;
    int used;

    public bool TryReserve(DateTimeOffset now)
    {
        var today = now.UtcDateTime.Date;
        if (today > day)
        {
            day = today;
            used = 0;
        }
        if (used >= Limit) return false;
        used++;
        return true;
    }

    public void Exhaust() => used = Limit;
}
