<?php

declare(strict_types=1);

namespace App\Models;

use App\Enums\{Mood, Level};

#[ObservedBy([LampObserver::class])]
#[Table(name: 'lamps')]
final class Lamp extends Model implements HasOwner, Countable
{
    use HasFactory, SoftDeletes {
        HasFactory::factory as protected baseFactory;
    }

    protected $casts = [
        'lit' => 'boolean',
        'mood' => Mood::class,
    ];
    public const array SIZES = ['s' => 1];
    public private(set) ?string $note = null;
    public string $label {
        get => strtoupper($this->note);
        set(string $value) { $this->note = $value; }
    }

    public function __construct(
        private readonly Shop $shop,
        protected ?string $name = null,
        public array $tags = [],
    ) {
        parent::__construct();
    }

    public function scopeLit(Builder $query, bool $on = true): Builder
    {
        return $query->where('lit', $on); // it's } here
    }

    #[Scope]
    protected function cheap(Builder $query): void
    {
        $query->where('price', '<', 5); # don't {
    }

    public function owner(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    protected function fullName(): Attribute
    {
        return Attribute::make(
            get: fn (mixed $v, array $a) => "{$a['first']} ${a['last']}",
            set: function (string $v) {
                return ['first' => $v];
            },
        );
    }

    public static function report(): string
    {
        $sql = <<<SQL
select *
from lamps }}
where a = '{$x}'
SQL;
        $raw = <<<'TXT'
            function fake() {
            TXT;

        return $sql . $raw;
    }

    public function count(): int { return 1; }

    abstract protected function later(int $a): void;
}

trait Shines
{
    public function bootShines(): void
    {
        static::creating(static fn (self $m) => $m->lit ??= true);
    }
}

enum Mood: string implements HasLabel
{
    case Calm = 'calm';
    case Busy = 'busy';

    public function label(): string
    {
        return match ($this) {
            self::Calm => 'Calm',
            self::Busy => 'Busy',
        };
    }
}

interface HasOwner
{
    public function owner(): BelongsTo;
}

if (! function_exists('lamp_price')) {
    function lamp_price(float $n): string
    {
        return '$' . number_format($n, 2);
    }
}

$double = fn (int $n): int => $n * 2;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('lamps', function (Blueprint $table) {
            $table->id();
        });
    }
};
