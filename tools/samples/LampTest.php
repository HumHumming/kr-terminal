<?php

use App\Models\Lamp;

beforeEach(function () {
    $this->lamp = Lamp::factory()->create();
});

describe('a lamp', function () {
    it('can be lit', function () {
        $this->lamp->light();
        expect($this->lamp->lit)->toBeTrue();
    })->group('lamps');

    test('has a price', fn () => expect(lamp_price(2))->toBe('$2.00'));
});

it('sells', function (int $count) {
    sellLamps($count);
})->with([
    1,
    2,
]);
